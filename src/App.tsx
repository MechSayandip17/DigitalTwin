import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  createInitialPlantState,
  tickSimulation,
  injectPlantFault,
  performStationMaintenance,
  toggleStationManualStop,
  updatePlantOperationalConfig,
  formatSimulatedClock,
  advanceToNextDay,
  triggerRandomMachineFailure,
  clearAllStationFaults,
  skipSimulationHours,
  updateSimulationDate,
  applyCustomLayoutToPlantTwin,
  getTodayCalendarDateString,
  createDefaultPerformanceHistory,
} from './simulation/plantEngine';
import type { FaultType } from './types/factory';
import { PlantSimulationState } from './types/factory';
import { CustomBlock, CustomConnection } from './types/customLayout';
import { FactoryCanvas } from './components/FactoryCanvas';
import { StationTelemetryDrawer } from './components/StationTelemetryDrawer';
import { OptimizationDashboard } from './components/OptimizationDashboard';
import { DataIntegrationGuideModal } from './components/DataIntegrationGuideModal';
import { QCSubsystemModal } from './components/QCSubsystemModal';
import { PlantConfigModal } from './components/PlantConfigModal';
import { ComponentDeepDiveView } from './components/ComponentDeepDiveView';
import { PerformanceTrendsCard } from './components/PerformanceTrendsCard';
import { MaterialTraceabilityModal } from './components/MaterialTraceabilityModal';
import { Employee, DEFAULT_EMPLOYEES } from './types/employee';
import { EmployeeManagementModal } from './components/EmployeeManagementModal';
import { PlantAIChatbotModal } from './components/PlantAIChatbotModal';
import { CustomLayoutBuilder } from './components/CustomLayoutBuilder';
import { FinanceAndERPView } from './components/FinanceAndERPView';
import { EnergyAnalyticsView } from './components/EnergyAnalyticsView';
import { ShiftSummaryModal } from './components/ShiftSummaryModal';
import { calculatePlantEnergyAnalytics } from './simulation/energyEngine';
import { generateShiftSummaryReport, buildUnifiedShiftReportPayload } from './utils/shiftSummaryReport';
import { formatHourOfDay } from './utils/shiftTime';
import { computeAdvanceDayArrears } from './utils/arrearsRollover';
import {
  canPersistToProductionStore,
  resolveEnvironmentStorageKey,
  isValidProductionSnapshot,
  pickNewestProductionState,
} from './utils/environmentIsolation';
import {
  getYesterdayDateString,
  validateModeDate,
  getModePermissions,
  sanitizeConfigProposal,
  computeAuthoritativeClock,
} from './utils/modeGovernance';
import { AuditTrailView } from './components/AuditTrailView';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Cpu,
  Layers,
  Sparkles,
  Wrench,
  Gauge,
  Zap,
  CheckCircle2,
  Clock,
  Truck,
  Users,
  Sliders,
  Calendar,
  RotateCcw,
  ArrowRight,
  TrendingUp,
  Flame,
  FileSpreadsheet,
  Bot,
  DollarSign,
  Compass,
  FastForward,
  LogOut,
  Boxes,
  UserCheck,
  ShieldCheck,
  ShieldAlert,
  XCircle,
  Check,
  Lock,
  Play,
  Pause,
  KeyRound,
  Eye,
  EyeOff,
  Radio,
  History,
} from 'lucide-react';
import { OperatorLoginPortal } from './components/OperatorLoginPortal';
import {
  AuthSession,
  OperatorProfile,
  TwinEnvironment,
  OrganisationRecord,
  PRECONFIGURED_OPERATORS,
  DESIGNATED_ADMINS,
  ParameterChangeRequest,
  isDesignatedAdminUser,
  isSayandipUser,
} from './types/auth';
import { EntityInspectionModal, InspectableStationId } from './components/EntityInspectionModal';
import { apiClient } from './services/apiClient';
import {
  testFirestoreConnection,
  subscribeParameterChangeRequests,
  subscribeFirestoreQuotaStatus,
  getClientFirestoreStatus,
} from './services/firebaseClient';

export default function App() {
  const [simulationState, setSimulationState] = useState<PlantSimulationState>(() => {
    try {
      let activeOrgId = 'iiests-mech';
      let activeEnv: TwinEnvironment = 'PRODUCTION';
      try {
        const savedSession = sessionStorage.getItem('digiTwin_auth_session');
        if (savedSession) {
          const parsedSession = JSON.parse(savedSession);
          if (parsedSession?.operator?.organisationId) {
            activeOrgId = parsedSession.operator.organisationId;
          }
          if (parsedSession?.environment) {
            activeEnv = parsedSession.environment;
          }
        }
      } catch {
        // ignore
      }

      if (activeEnv !== 'PRODUCTION') {
        const sandboxRaw = localStorage.getItem(resolveEnvironmentStorageKey(activeEnv, activeOrgId));
        if (sandboxRaw) {
          const parsedSandbox = JSON.parse(sandboxRaw);
          if (parsedSandbox && parsedSandbox.stations && parsedSandbox.config) {
            return { ...parsedSandbox, targetEnvironment: activeEnv, isRunning: false };
          }
        }
        return { ...createInitialPlantState(undefined, false), targetEnvironment: activeEnv };
      }

      // PRODUCTION mode: restore strictly from valid Production snapshots (never Simulation/Historical)
      const tenantKey = `aerotwin_tenant_state_${activeOrgId}`;
      const rawTenant = localStorage.getItem(tenantKey);
      const rawGlobal = localStorage.getItem('aerotwin_saved_simulation_full');
      const parsedTenant = rawTenant ? JSON.parse(rawTenant) : null;
      const parsedGlobal = rawGlobal ? JSON.parse(rawGlobal) : null;
      const chosen = pickNewestProductionState(parsedGlobal, parsedTenant);

      if (chosen) {
        let restored: PlantSimulationState = { ...chosen, targetEnvironment: 'PRODUCTION' };
        const lastSaved = chosen._serverSavedTimestamp || chosen._savedWallTime || localStorage.getItem('aerotwin_last_saved_wall_time');
        if (chosen.isRunning && lastSaved) {
          const elapsed = Math.max(0, (Date.now() - Number(lastSaved)) / 1000);
          if (elapsed > 1 && elapsed < 86400 * 7) {
            const speed = chosen.simulationSpeed || 1;
            const simSecs = elapsed * speed;
            const steps = 30;
            const dt = simSecs / steps;
            for (let i = 0; i < steps; i++) {
              restored = tickSimulation(restored, dt);
            }
          }
        }
        return restored;
      }
      const saved = localStorage.getItem('aerotwin_plant_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        return { ...createInitialPlantState(parsed, false), targetEnvironment: 'PRODUCTION' };
      }
    } catch {
      // ignore storage access errors
    }
    return { ...createInitialPlantState(undefined, false), targetEnvironment: 'PRODUCTION' };
  });
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isQCModalOpen, setIsQCModalOpen] = useState(false);
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  const [isTraceabilityModalOpen, setIsTraceabilityModalOpen] = useState(false);
  const [selectedQCId, setSelectedQCId] = useState<string>('qc_rm1');
  const [activeMainTab, setActiveMainTab] = useState<
    'optimization' | 'performance_trends' | 'component_deep_dive' | 'leaderboard' | 'qc_subsystem'
  >('optimization');

  // New Modes & Modals
  const [activeViewMode, setActiveViewMode] = useState<
    'simevents_twin' | 'custom_builder' | 'finance_erp' | 'energy_analytics'
  >('simevents_twin');
  const [isEmployeeModalOpen, setIsEmployeeModalOpen] = useState(false);
  const [isAIChatbotOpen, setIsAIChatbotOpen] = useState(false);
  const [isShiftSummaryOpen, setIsShiftSummaryOpen] = useState(false);
  const [sweepToast, setSweepToast] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Employee[]>(() => {
    try {
      const saved = localStorage.getItem('aerotwin_employees');
      if (saved) {
        const parsed: Employee[] = JSON.parse(saved);
        const clean = parsed.filter(e => !e.employeeId.includes('TEST') && !e.name.includes('test.') && !e.name.includes('TEST-'));
        if (clean.length > 0) return clean;
      }
    } catch {
      // ignore
    }
    return DEFAULT_EMPLOYEES;
  });

  // Load and synchronize employee roster from server
  useEffect(() => {
    apiClient.getEmployees().then(list => {
      if (list && list.length > 0) {
        setEmployees(list);
        try {
          localStorage.setItem('aerotwin_employees', JSON.stringify(list));
        } catch {}
      }
    });
  }, []);

  const handleUpdateEmployees = (newEmployees: Employee[]) => {
    setEmployees(newEmployees);
    try {
      localStorage.setItem('aerotwin_employees', JSON.stringify(newEmployees));
    } catch {
      // ignore
    }
  };

  // Operator Authentication & Digital Twin Environment Session
  // High-Security Terminal Standard: sessionStorage ensures browser refresh returns to portal
  const [authSession, setAuthSession] = useState<AuthSession>(() => {
    try {
      const saved = sessionStorage.getItem('digiTwin_auth_session');
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return {
      isAuthenticated: false,
      operator: PRECONFIGURED_OPERATORS[0],
      environment: 'PRODUCTION',
      sessionToken: '',
      loginTimestamp: 0,
    };
  });

  const [isApprovalsModalOpen, setIsApprovalsModalOpen] = useState(false);
  const [approvalsModalTab, setApprovalsModalTab] = useState<'proposals' | 'audit'>('proposals');
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [changePwdForm, setChangePwdForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmNewPassword: '',
  });
  const [showChangePwdFields, setShowChangePwdFields] = useState({
    current: false,
    next: false,
    confirm: false,
  });
  const [changePwdStatus, setChangePwdStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isChangingPwd, setIsChangingPwd] = useState(false);

  // Bank-grade session timer & live server clock synchronization telemetry
  const [sessionElapsedSec, setSessionElapsedSec] = useState(0);
  const [clockSyncInfo, setClockSyncInfo] = useState<{
    synced: boolean;
    lastSyncWallMs: number;
    stateVersion: number;
  }>({ synced: false, lastSyncWallMs: 0, stateVersion: 0 });
  const serverTimeOffsetMsRef = useRef<number>(0);

  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    action: 'START' | 'PAUSE' | 'RESET' | 'ADVANCE_DAY';
    title: string;
    description: string;
    confirmLabel: string;
    isDestructive?: boolean;
  } | null>(null);
  const [isProcessingAction, setIsProcessingAction] = useState(false);
  const [changeRequests, setChangeRequests] = useState<ParameterChangeRequest[]>([]);
  const [firebaseConnected, setFirebaseConnected] = useState<boolean>(true);
  const [firebaseQuotaInfo, setFirebaseQuotaInfo] = useState(() => getClientFirestoreStatus());
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState<boolean>(false);
  const [liveSyncedReportMeta, setLiveSyncedReportMeta] = useState<{
    syncedAt?: string;
    lastAuditAction?: string;
    shiftCompletedRemotely?: boolean;
    remoteDayNumber?: number;
  }>({});

  // Validate Firestore connection on boot and monitor server/client quota state
  useEffect(() => {
    testFirestoreConnection().then((res) => {
      setFirebaseConnected(res.connected);
      if (res.connected) {
        console.log(`[DigiTwin] Firebase connected to ${res.projectId} (DB: ${res.databaseId}, Storage: ${res.storageBucket})`);
      }
      if (res.quotaExceeded) {
        setFirebaseQuotaInfo(getClientFirestoreStatus());
      }
    });

    const unsubQuota = subscribeFirestoreQuotaStatus(() => {
      setFirebaseQuotaInfo(getClientFirestoreStatus());
    });

    const refreshServerStatus = () => {
      apiClient.getFirebaseStatus().then((status) => {
        if (status.quotaExceeded) {
          setFirebaseQuotaInfo((prev) => ({
            ...prev,
            quotaExceeded: true,
            projectId: status.projectId || prev.projectId,
            databaseId: status.databaseId || prev.databaseId,
            pricingUrl: status.pricingUrl || prev.pricingUrl,
            consoleUrl: status.consoleUrl || prev.consoleUrl,
            lastReason: status.lastReason || prev.lastReason,
          }));
        }
      });
    };

    refreshServerStatus();
    const statusPoll = setInterval(refreshServerStatus, 15000);
    return () => {
      unsubQuota();
      clearInterval(statusPoll);
    };
  }, []);

  // Load change requests for admin review and subscribe to real-time updates
  const loadChangeRequests = async () => {
    try {
      const list = await apiClient.getChangeRequests();
      setChangeRequests(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadChangeRequests();
    const unsub = subscribeParameterChangeRequests((cloudReqs) => {
      if (Array.isArray(cloudReqs) && cloudReqs.length > 0) {
        setChangeRequests(cloudReqs);
      }
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  // High-Security Terminal Enforcement:
  // Browser refresh/reload clears auth session so user is logged out, while PRODUCTION and SANDBOX states stay isolated
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (!authSession.isAuthenticated) {
        sessionStorage.removeItem('digiTwin_auth_session');
        localStorage.removeItem('digiTwin_auth_session');
        return;
      }
      const activeOrg = authSession.operator?.organisationId || 'iiests-mech';
      try {
        const stateWithWall = { ...simulationState, _savedWallTime: Date.now() };
        if (canPersistToProductionStore(authSession.environment, simulationState?.targetEnvironment)) {
          localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(stateWithWall));
          localStorage.setItem(`aerotwin_tenant_state_${activeOrg}`, JSON.stringify(stateWithWall));
          localStorage.setItem('aerotwin_last_saved_wall_time', String(Date.now()));
        } else {
          localStorage.setItem(
            resolveEnvironmentStorageKey(authSession.environment, activeOrg),
            JSON.stringify({ ...stateWithWall, targetEnvironment: authSession.environment })
          );
        }
      } catch {
        // ignore
      }
      sessionStorage.removeItem('digiTwin_auth_session');
      localStorage.removeItem('digiTwin_auth_session');
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [simulationState, authSession]);

  const handleLogin = async (
    operator: OperatorProfile,
    environment: TwinEnvironment,
    organisation?: OrganisationRecord,
    sessionToken?: string
  ) => {
    const orgName = organisation?.name || operator.organisation || 'Mechanical Engg. Dept., IIESTS';
    const orgId = organisation?.id || operator.organisationId || 'iiests-mech';
    const isSuperAdmin = isDesignatedAdminUser(operator);
    const effectiveEnv: TwinEnvironment =
      isSuperAdmin && environment !== 'SIMULATION' && environment !== 'HISTORICAL'
        ? 'PRODUCTION'
        : environment;

    // Keep verified JWT strictly in memory (never localStorage/sessionStorage)
    if (sessionToken) {
      apiClient.setAuthToken(sessionToken);
    }

    // Flush active in-memory Production state before switching into Simulation/Historical sandbox
    if (
      effectiveEnv !== 'PRODUCTION' &&
      authSession.isAuthenticated &&
      canPersistToProductionStore(authSession.environment, simulationState?.targetEnvironment)
    ) {
      try {
        const prodSnapshot = {
          ...simulationState,
          targetEnvironment: 'PRODUCTION' as TwinEnvironment,
          _savedWallTime: Date.now(),
        };
        localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(prodSnapshot));
        localStorage.setItem(`aerotwin_tenant_state_${orgId}`, JSON.stringify(prodSnapshot));
        localStorage.setItem('aerotwin_last_saved_wall_time', String(Date.now()));
        apiClient.saveModeState(orgId, 'PRODUCTION', prodSnapshot).catch(() => {});
      } catch {
        // ignore
      }
    }

    const updatedOp = { ...operator, organisation: orgName, organisationId: orgId };
    const loginNow = Date.now();
    const session: AuthSession = {
      isAuthenticated: true,
      operator: updatedOp,
      environment: effectiveEnv,
      sessionToken: '', // Stored strictly in memory via apiClient.setAuthToken
      loginTimestamp: loginNow,
    };
    setAuthSession(session);
    setSessionElapsedSec(0);

    try {
      sessionStorage.setItem('digiTwin_auth_session', JSON.stringify(session));
      const todayStr = getTodayCalendarDateString();
      const yesterdayStr = getYesterdayDateString(todayStr);

      if (effectiveEnv === 'PRODUCTION') {
        // PRODUCTION MODE: Authoritative server DB + synchronized server clock + locked to today's calendar date
        let parsedLocal: any = null;
        try {
          const localTenant = localStorage.getItem(`aerotwin_tenant_state_${orgId}`);
          const localGlobal = localStorage.getItem('aerotwin_saved_simulation_full');
          const c1 = localTenant ? JSON.parse(localTenant) : null;
          const c2 = localGlobal ? JSON.parse(localGlobal) : null;
          parsedLocal = pickNewestProductionState(c2, c1);
        } catch {
          parsedLocal = null;
        }

        const [remoteMode, clockSync] = await Promise.all([
          apiClient.loadModeState(orgId, 'PRODUCTION'),
          apiClient.getProductionClockSync(orgId),
        ]);
        const rawRemote = remoteMode?.stations
          ? remoteMode
          : remoteMode?.state?.stations
          ? remoteMode.state
          : null;
        // Prefer authoritative server state when available (especially when stateVersion > local)
        let chosen: any = rawRemote || parsedLocal;
        if (rawRemote && parsedLocal) {
          const rVer = Number(rawRemote.stateVersion || 0);
          const lVer = Number(parsedLocal.stateVersion || 0);
          chosen = rVer >= lVer ? rawRemote : pickNewestProductionState(parsedLocal, rawRemote);
        }

        const clockAnchor = clockSync?.clockAnchor || (typeof clockSync?.simulatedSecondsOfDay === 'number' ? clockSync : null);
        if (clockSync?.serverNowMs) {
          serverTimeOffsetMsRef.current = clockSync.serverNowMs - Date.now();
        }
        if (clockAnchor) {
          setClockSyncInfo({
            synced: true,
            lastSyncWallMs: Date.now(),
            stateVersion: clockSync?.stateVersion ?? clockAnchor.stateVersion ?? 0,
          });
        }

        if (chosen) {
          const shouldRun =
            clockAnchor !== null
              ? Boolean(clockAnchor.isRunning)
              : chosen.isRunning !== undefined
              ? Boolean(chosen.isRunning)
              : true;

          let updatedState: PlantSimulationState = {
            ...chosen,
            targetEnvironment: 'PRODUCTION',
            isRunning: shouldRun,
            simulationSpeed: clockAnchor?.simulationSpeed ?? chosen.simulationSpeed ?? 1,
            config: {
              ...chosen.config,
              simulatedDate: todayStr, // Strict Production rule: locked to today
            },
          };

          if (clockAnchor) {
            const authClock = computeAuthoritativeClock(clockAnchor, Date.now() + serverTimeOffsetMsRef.current);
            updatedState = {
              ...updatedState,
              timeSeconds: authClock.timeSeconds,
              simulationSpeed: authClock.simulationSpeed,
              isRunning: authClock.isRunning,
              stateVersion: clockSync?.stateVersion ?? clockAnchor.stateVersion ?? updatedState.stateVersion ?? 0,
              config: {
                ...updatedState.config,
                simulatedDate: todayStr,
                simulatedDayCount: authClock.simulatedDayCount,
                simulatedSecondsOfDay: authClock.simulatedSecondsOfDay,
              },
            };
          } else {
            const savedWall = chosen._serverSavedTimestamp || chosen._savedWallTime;
            if (shouldRun && savedWall) {
              const elapsedRealSeconds = Math.max(0, (Date.now() - Number(savedWall)) / 1000);
              if (elapsedRealSeconds > 0.5 && elapsedRealSeconds < 86400 * 7) {
                const speed = chosen.simulationSpeed || 1;
                const simSecondsToAdvance = elapsedRealSeconds * speed;
                const maxChunks = 30;
                const chunkDt = simSecondsToAdvance / maxChunks;
                for (let i = 0; i < maxChunks; i++) {
                  updatedState = tickSimulation(updatedState, chunkDt);
                }
                updatedState.config.simulatedDate = todayStr;
              }
            }
          }
          setSimulationState(updatedState);
        } else {
          setSimulationState(prev => {
            const baseFresh = isValidProductionSnapshot(prev)
              ? { ...prev, targetEnvironment: 'PRODUCTION' as TwinEnvironment }
              : { ...createInitialPlantState(prev.config, false), targetEnvironment: 'PRODUCTION' as TwinEnvironment };
            if (clockAnchor) {
              const authClock = computeAuthoritativeClock(clockAnchor, Date.now() + serverTimeOffsetMsRef.current);
              return {
                ...baseFresh,
                isRunning: authClock.isRunning,
                simulationSpeed: authClock.simulationSpeed,
                timeSeconds: authClock.timeSeconds,
                stateVersion: clockSync?.stateVersion ?? clockAnchor.stateVersion ?? 0,
                config: {
                  ...baseFresh.config,
                  simulatedDate: todayStr,
                  simulatedDayCount: authClock.simulatedDayCount,
                  simulatedSecondsOfDay: authClock.simulatedSecondsOfDay,
                },
              };
            }
            return {
              ...baseFresh,
              isRunning: true,
              config: { ...baseFresh.config, simulatedDate: todayStr },
            };
          });
        }
      } else {
        // ISOLATED SANDBOX MODES: SIMULATION or HISTORICAL (each has its own server DB file + localStorage key)
        const remoteSandbox = await apiClient.loadModeState(orgId, effectiveEnv);
        let restoredSandbox: PlantSimulationState | null =
          remoteSandbox?.stations && remoteSandbox?.config
            ? remoteSandbox
            : remoteSandbox?.state?.stations && remoteSandbox?.state?.config
            ? remoteSandbox.state
            : null;

        if (!restoredSandbox) {
          const sandboxKey = resolveEnvironmentStorageKey(effectiveEnv, orgId);
          const savedSandbox = localStorage.getItem(sandboxKey);
          if (savedSandbox) {
            try {
              const parsed = JSON.parse(savedSandbox);
              if (parsed && parsed.stations && parsed.config) {
                restoredSandbox = parsed;
              }
            } catch {
              // ignore
            }
          }
        }

        const baseSandbox: PlantSimulationState = restoredSandbox
          ? { ...restoredSandbox, targetEnvironment: effectiveEnv, isRunning: false }
          : {
              ...createInitialPlantState(stateRef.current.config, false),
              targetEnvironment: effectiveEnv,
              isRunning: false,
            };

        // Enforce HISTORICAL date rule: strictly previous dates (< today)
        if (effectiveEnv === 'HISTORICAL') {
          const dateCheck = validateModeDate('HISTORICAL', baseSandbox.config.simulatedDate || '', todayStr);
          if (!dateCheck.valid) {
            baseSandbox.config = {
              ...baseSandbox.config,
              simulatedDate: yesterdayStr,
            };
          }
        }
        setSimulationState(baseSandbox);
      }
    } catch {
      // ignore
    }
  };

  // 4 Designated Super-Admins (supports all 4 @students.iiests.ac.in emails, original emails, and badges)
  const isAdmin = useMemo(() => {
    if (!authSession.isAuthenticated || !authSession.operator) return false;
    return isDesignatedAdminUser(authSession.operator);
  }, [authSession]);

  const isSayandip = useMemo(() => {
    if (!authSession.isAuthenticated || !authSession.operator) return false;
    return isSayandipUser(authSession.operator);
  }, [authSession]);

  const modePermissions = useMemo(
    () => getModePermissions(authSession.environment, isAdmin),
    [authSession.environment, isAdmin]
  );

  // Permissions & Access Controls:
  const canAccessFinance = useMemo(() => {
    if (isAdmin) return true;
    const role = authSession.operator?.role;
    const perms = authSession.operator?.permissions || [];
    return (
      role === 'PLANT_SUPERVISOR' ||
      role === 'ERP_MRP_CONTROLLER' ||
      role === 'MRP_ERP_LEAD' ||
      perms.includes('ERP_MRP_CONFIG') ||
      perms.includes('FINANCIAL_ADMIN')
    );
  }, [isAdmin, authSession.operator]);

  // Simulation Time-Warp Controls: Admin-only in Production; operators have full control in Simulation & Historical
  const canControlSimulationTime = isAdmin || authSession.environment !== 'PRODUCTION';

  // Employee Roster Management: Only Admins can add or edit employee records
  const canManageEmployees = isAdmin;

  const lastLocalMutationRef = useRef<number>(0);

  const flushStateToStorage = (
    nextState: PlantSimulationState,
    forceServerSync: boolean = true,
    syncOptions?: { bumpVersion?: boolean; broadcastReason?: string }
  ) => {
    if (!authSession.isAuthenticated || !nextState) return;
    const activeOrg = authSession.operator?.organisationId || 'iiests-mech';
    const nowWall = Date.now();
    lastLocalMutationRef.current = nowWall;

    if (!canPersistToProductionStore(authSession.environment, nextState?.targetEnvironment)) {
      const sandboxKey = resolveEnvironmentStorageKey(authSession.environment, activeOrg);
      const sandboxPayload: PlantSimulationState = {
        ...nextState,
        targetEnvironment: authSession.environment,
        _savedWallTime: nowWall,
      };
      try {
        localStorage.setItem(sandboxKey, JSON.stringify(sandboxPayload));
      } catch {
        // ignore
      }
      if (forceServerSync) {
        apiClient.saveModeState(activeOrg, authSession.environment, sandboxPayload).catch(() => {});
      }
      return;
    }

    try {
      const todayStr = getTodayCalendarDateString();
      const prodSnapshot: PlantSimulationState = {
        ...nextState,
        targetEnvironment: 'PRODUCTION',
        config: {
          ...nextState.config,
          simulatedDate: todayStr,
        },
        _savedWallTime: nowWall,
      };
      localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(prodSnapshot));
      localStorage.setItem('aerotwin_last_saved_wall_time', String(nowWall));
      localStorage.setItem('aerotwin_plant_config', JSON.stringify(prodSnapshot.config));
      localStorage.setItem(`aerotwin_tenant_state_${activeOrg}`, JSON.stringify(prodSnapshot));
      if (forceServerSync) {
        apiClient.saveModeState(activeOrg, 'PRODUCTION', prodSnapshot, syncOptions).catch(() => {});
      }
    } catch {
      // ignore
    }
  };

  // Bank-grade active session elapsed timer
  useEffect(() => {
    if (!authSession.isAuthenticated) return;
    const interval = setInterval(() => {
      setSessionElapsedSec(Math.max(0, Math.floor((Date.now() - (authSession.loginTimestamp || Date.now())) / 1000)));
    }, 1000);
    return () => clearInterval(interval);
  }, [authSession.isAuthenticated, authSession.loginTimestamp]);

  // Continuous periodic flush while running
  // In Production, only Admins flush routine simulation ticks to avoid non-admin devices overwriting authoritative clock
  useEffect(() => {
    if (!authSession.isAuthenticated || !simulationState.isRunning) return;
    const isProd = authSession.environment === 'PRODUCTION';
    if (isProd && !isAdmin) return;
    const flushInterval = setInterval(() => {
      flushStateToStorage(stateRef.current, true);
    }, 3000);
    return () => clearInterval(flushInterval);
  }, [
    authSession.isAuthenticated,
    authSession.environment,
    authSession.operator?.organisationId,
    simulationState.isRunning,
    isAdmin,
  ]);

  // Immediate/short-debounce persistence when paused or discrete shift state changes
  useEffect(() => {
    if (!authSession.isAuthenticated) return;
    if (simulationState.isRunning) return;
    if (authSession.environment === 'PRODUCTION' && !isAdmin) return;
    const timer = setTimeout(() => {
      flushStateToStorage(stateRef.current, true);
    }, 450);
    return () => clearTimeout(timer);
  }, [
    authSession.isAuthenticated,
    authSession.environment,
    authSession.operator?.organisationId,
    simulationState.isRunning,
    simulationState.config.simulatedDayCount,
    simulationState.config.shiftDurationHours,
    simulationState.config.shiftStartHour,
    simulationState.config.dailyTargetUnits,
    simulationState.config.arrearsUnits,
    simulationState.completedCount,
    simulationState.rejectedCount,
    isAdmin,
  ]);

  const handleSignOut = () => {
    const activeOrg = authSession.operator?.organisationId || 'iiests-mech';
    try {
      const stateWithWall = { ...simulationState, _savedWallTime: Date.now() };
      if (canPersistToProductionStore(authSession.environment, simulationState?.targetEnvironment)) {
        if (isAdmin) {
          const prodPayload = { ...stateWithWall, targetEnvironment: 'PRODUCTION' as TwinEnvironment };
          localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(prodPayload));
          localStorage.setItem(`aerotwin_tenant_state_${activeOrg}`, JSON.stringify(prodPayload));
          localStorage.setItem('aerotwin_last_saved_wall_time', String(Date.now()));
          apiClient.saveModeState(activeOrg, 'PRODUCTION', prodPayload).catch(() => {});
        }
      } else {
        const sandboxPayload = { ...stateWithWall, targetEnvironment: authSession.environment };
        localStorage.setItem(resolveEnvironmentStorageKey(authSession.environment, activeOrg), JSON.stringify(sandboxPayload));
        apiClient.saveModeState(activeOrg, authSession.environment, sandboxPayload).catch(() => {});
      }
    } catch {
      // ignore
    }

    apiClient.clearAuthToken();
    const unauth: AuthSession = {
      isAuthenticated: false,
      operator: authSession.operator,
      environment: authSession.environment,
      sessionToken: '',
      loginTimestamp: 0,
    };
    setAuthSession(unauth);
    setActiveViewMode('simevents_twin');
    setClockSyncInfo({ synced: false, lastSyncWallMs: 0, stateVersion: 0 });
    try {
      sessionStorage.removeItem('digiTwin_auth_session');
      localStorage.removeItem('digiTwin_auth_session');
    } catch {
      // ignore
    }
  };

  // In-app Change Password Handler (persists salted scrypt hash directly via verified JWT)
  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangePwdStatus(null);
    if (!changePwdForm.currentPassword || !changePwdForm.newPassword) {
      setChangePwdStatus({ type: 'err', text: 'Please enter both your current password and new password.' });
      return;
    }
    if (changePwdForm.newPassword.length < 6) {
      setChangePwdStatus({ type: 'err', text: 'New password must be at least 6 characters.' });
      return;
    }
    if (changePwdForm.newPassword !== changePwdForm.confirmNewPassword) {
      setChangePwdStatus({ type: 'err', text: 'New password and confirmation do not match.' });
      return;
    }

    setIsChangingPwd(true);
    const res = await apiClient.changePassword(changePwdForm.currentPassword, changePwdForm.newPassword);
    setIsChangingPwd(false);
    if (res.success) {
      setChangePwdStatus({ type: 'ok', text: res.message || 'Password updated and saved securely!' });
      setChangePwdForm({ currentPassword: '', newPassword: '', confirmNewPassword: '' });
      setTimeout(() => {
        setIsChangePasswordOpen(false);
        setChangePwdStatus(null);
      }, 2200);
    } else {
      setChangePwdStatus({ type: 'err', text: res.error || 'Could not update password.' });
    }
  };

  // Handle parameter / conveyor proposals from non-admin operators in Production
  const handleParameterApprovalRequest = async (
    changes: Partial<any>,
    titleOrReason?: string,
    descriptionText?: string,
    category: ParameterChangeRequest['category'] = 'SHIFT_LOGISTICS'
  ) => {
    const authorName = authSession.operator?.name || 'Plant Operator';
    const authorBadge = authSession.operator?.badgeId || 'ME-OPR';
    const sanitizedChanges = sanitizeConfigProposal(changes || {});
    const propTitle =
      titleOrReason ||
      (Object.keys(sanitizedChanges).length > 0
        ? `Parameter Adjustment: ${Object.keys(sanitizedChanges).join(', ')}`
        : 'Shift & Operational Adjustment');
    const propDesc =
      descriptionText ||
      titleOrReason ||
      'Proposed parameter updates submitted for administrator review and approval.';

    const res = await apiClient.submitChangeRequest({
      requestedByName: authorName,
      requesterName: authorName,
      requestedByBadge: authorBadge,
      requesterBadge: authorBadge,
      requestedByRole: authSession.operator?.role || 'PLANT_OPERATOR',
      requesterEmail: authSession.operator?.email || '',
      organisationId: authSession.operator?.organisationId || 'iiests-mech',
      organisationName: authSession.operator?.organisation || 'Mechanical Engg. Dept., IIESTS',
      category,
      title: propTitle,
      description: propDesc,
      reason: propDesc,
      proposedChanges: sanitizedChanges,
      proposedConfigChanges: sanitizedChanges,
    });
    if (res.success) {
      setSweepToast('Proposal Submitted: Sent to System Administrators for approval.');
      setTimeout(() => setSweepToast(null), 4500);
      loadChangeRequests();
    } else {
      setSweepToast(`Submission error: ${res.error || 'Failed to submit proposal'}`);
      setTimeout(() => setSweepToast(null), 4500);
    }
  };

  // Handle Custom Layout Proposal from non-admin operators in Production
  const handleProposeCustomLayout = async (
    blocks: CustomBlock[],
    connections: CustomConnection[],
    title: string,
    description: string
  ) => {
    const authorName = authSession.operator?.name || 'Plant Operator';
    const authorBadge = authSession.operator?.badgeId || 'ME-OPR';
    const res = await apiClient.submitChangeRequest({
      requestedByName: authorName,
      requesterName: authorName,
      requestedByBadge: authorBadge,
      requesterBadge: authorBadge,
      requestedByRole: authSession.operator?.role || 'PLANT_OPERATOR',
      requesterEmail: authSession.operator?.email || '',
      organisationId: authSession.operator?.organisationId || 'iiests-mech',
      organisationName: authSession.operator?.organisation || 'Mechanical Engg. Dept., IIESTS',
      category: 'CUSTOM_LAYOUT',
      title,
      description,
      reason: description,
      proposedChanges: { customLayoutBlockCount: blocks.length, customLayoutWireCount: connections.length },
      proposedConfigChanges: {},
      proposedLayout: { blocks, connections },
    });
    if (res.success) {
      setSweepToast(
        'Layout Proposal Submitted: Admin approval required in Production mode (stored entities remain preserved).'
      );
      setTimeout(() => setSweepToast(null), 5000);
      loadChangeRequests();
    } else {
      setSweepToast(`Layout Proposal Error: ${res.error || 'Failed to submit proposal'}`);
      setTimeout(() => setSweepToast(null), 4500);
    }
  };

  // Admin approves or rejects proposal — commits & broadcasts immediately to Shift & Logistics and Physical Twin!
  const handleReviewProposal = async (requestId: string, approved: boolean) => {
    const targetReq = changeRequests.find(r => r.id === requestId);
    const res = await apiClient.reviewChangeRequest(
      requestId,
      approved,
      authSession.operator?.email,
      authSession.operator?.badgeId
    );
    if (!res.success) {
      setSweepToast(`Proposal Review Blocked: ${res.message || 'Admin authorization failed'}`);
      setTimeout(() => setSweepToast(null), 4500);
      return;
    }
    if (approved) {
      let nextState = stateRef.current;
      if (res.appliedState && res.appliedState.stations && res.appliedState.config) {
        // Hydrate updated config & layout from authoritative server state while preserving any in-flight live entities
        nextState = {
          ...nextState,
          config: {
            ...nextState.config,
            ...res.appliedState.config,
            simulatedDate:
              authSession.environment === 'PRODUCTION'
                ? getTodayCalendarDateString()
                : res.appliedState.config.simulatedDate || nextState.config.simulatedDate,
          },
          stations: res.appliedState.stations,
          customConnections: res.appliedState.customConnections ?? nextState.customConnections,
          customLayoutAppliedAt: res.appliedState.customLayoutAppliedAt ?? nextState.customLayoutAppliedAt,
          customLayoutVersion: res.appliedState.customLayoutVersion ?? nextState.customLayoutVersion,
          stateVersion: res.appliedState.stateVersion ?? (nextState.stateVersion || 0) + 1,
          // Preserve live entities if current state already has them active
          entities:
            nextState.entities.length > 0 ? nextState.entities : res.appliedState.entities || [],
        };
      } else if (targetReq) {
        if (targetReq.proposedLayout?.blocks?.length) {
          nextState = applyCustomLayoutToPlantTwin(
            nextState,
            targetReq.proposedLayout.blocks,
            targetReq.proposedLayout.connections || []
          );
        }
        const rawChanges = targetReq.proposedChanges || targetReq.proposedConfigChanges || {};
        const cleanChanges = sanitizeConfigProposal(rawChanges);
        if (Object.keys(cleanChanges).length > 0) {
          nextState = updatePlantOperationalConfig(nextState, cleanChanges);
        }
      }
      setSimulationState(nextState);
      flushStateToStorage(nextState, false);
      setSweepToast(
        targetReq?.category === 'CUSTOM_LAYOUT' || targetReq?.proposedLayout
          ? 'Layout Proposal Approved & Applied to Physical Plant Twin (all stored entities preserved)!'
          : `Proposal Approved & Applied to Shift & Logistics for ${authSession.operator.organisation}!`
      );
    } else {
      setSweepToast('Proposal rejected.');
    }
    setTimeout(() => setSweepToast(null), 4500);
    await loadChangeRequests();
  };

  // Station Entity Inspection Modal State
  const [inspectionStationId, setInspectionStationId] = useState<InspectableStationId | null>(null);

  // Real-time Plant Energy Analytics (active machine states, spindle RPMs, cooling systems)
  const plantEnergyAnalytics = useMemo(() => {
    return calculatePlantEnergyAnalytics(simulationState?.stations || {}, simulationState?.config);
  }, [simulationState?.stations, simulationState?.config]);

  // Daily Shift Summary Report (maintenance events, energy consumed, cumulative RUL reduction)
  const shiftSummaryReport = useMemo(() => {
    return generateShiftSummaryReport(simulationState, plantEnergyAnalytics);
  }, [simulationState, plantEnergyAnalytics]);

  // Real-time Daily Shift Report Sync (PRODUCTION -> Admin Portal + Firestore + SSE)
  const shiftSummaryRef = useRef(shiftSummaryReport);
  shiftSummaryRef.current = shiftSummaryReport;

  useEffect(() => {
    if (!authSession.isAuthenticated) return;
    if (!canPersistToProductionStore(authSession.environment, stateRef.current?.targetEnvironment)) return;
    const orgId = authSession.operator?.organisationId || 'iiests-mech';

    const pushShiftReport = () => {
      const currState = stateRef.current;
      if (!canPersistToProductionStore(authSession.environment, currState?.targetEnvironment)) return;
      const unified = buildUnifiedShiftReportPayload(shiftSummaryRef.current, currState);
      apiClient.saveDailyShiftReport(orgId, unified).catch(() => {});
    };

    // Push immediately on login / pause / shift close / day / target / config change
    pushShiftReport();
    if (!simulationState.isRunning) {
      return;
    }
    const interval = setInterval(pushShiftReport, 10000);
    return () => clearInterval(interval);
  }, [
    authSession.isAuthenticated,
    authSession.environment,
    authSession.operator?.organisationId,
    simulationState.isRunning,
    simulationState.config.isShiftOpen,
    simulationState.config.shiftDurationHours,
    simulationState.config.shiftStartHour,
    simulationState.config.simulatedDayCount,
    simulationState.completedCount,
    simulationState.rejectedCount,
  ]);

  // Real-time Firestore + SSE listener on Shift Summary Report (updates when admin closes shift or logs audit)
  useEffect(() => {
    if (!authSession.isAuthenticated) return;
    const orgId = authSession.operator?.organisationId || 'iiests-mech';
    const unsubscribe = apiClient.subscribeDailyShiftReportRealtime(
      orgId,
      (incoming) => {
        if (!incoming) return;
        const remoteClosed = incoming.isShiftOpen === false || incoming.shiftStatus === 'SHIFT_COMPLETED';
        setLiveSyncedReportMeta({
          syncedAt: incoming.lastUpdatedAt || new Date().toISOString(),
          lastAuditAction: incoming.lastAuditAction,
          shiftCompletedRemotely: remoteClosed,
          remoteDayNumber: incoming.dayNumber ?? incoming.simulatedDayCount,
        });
      },
      () => {
        // ignore intermittent listener fallback
      }
    );
    return () => unsubscribe();
  }, [authSession.isAuthenticated, authSession.operator?.organisationId]);

  // Auto-trigger Shift Summary Modal and flush report immediately when shift closes
  const prevIsShiftOpenRef = useRef(simulationState?.config?.isShiftOpen ?? true);
  useEffect(() => {
    const isShiftOpenNow = simulationState?.config?.isShiftOpen ?? true;
    const simSec = simulationState?.config?.simulatedSecondsOfDay ?? 8 * 3600;
    const shiftStartSec = (simulationState?.config?.shiftStartHour ?? 8) * 3600;
    if (prevIsShiftOpenRef.current && !isShiftOpenNow && simSec > shiftStartSec) {
      setIsShiftSummaryOpen(true);
      if (authSession.isAuthenticated && canPersistToProductionStore(authSession.environment, simulationState?.targetEnvironment)) {
        const orgId = authSession.operator?.organisationId || 'iiests-mech';
        const unified = buildUnifiedShiftReportPayload(shiftSummaryRef.current, simulationState);
        apiClient.saveDailyShiftReport(orgId, { ...unified, lastAuditAction: 'SHIFT_CLOSED' }).catch(() => {});
      }
    }
    prevIsShiftOpenRef.current = isShiftOpenNow;
  }, [simulationState.config.isShiftOpen]);

  // Simulation timer loop
  const stateRef = useRef(simulationState);
  stateRef.current = simulationState;

  useEffect(() => {
    let lastTime = performance.now();
    const interval = setInterval(() => {
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      // Bound dt to prevent erratic jumps on background tab
      const safeDt = Math.min(0.2, Math.max(0.01, dt));

      setSimulationState(prev => tickSimulation(prev, safeDt));
    }, 100);

    return () => clearInterval(interval);
  }, []);

  // Bank-Grade Multi-Device Live Production SSE Clock & State Synchronizer
  // Guarantees every device logged into PRODUCTION sees the exact same timer and immediately receives approved Shift & Logistics / Layout updates
  useEffect(() => {
    if (!authSession.isAuthenticated || authSession.environment !== 'PRODUCTION') return;
    const orgId = authSession.operator?.organisationId || 'iiests-mech';

    const unsubscribe = apiClient.subscribeProductionStateRealtime(orgId, (event) => {
      if (!event) return;
      const todayStr = getTodayCalendarDateString();

      const clk = event.clockAnchor || event.clock;
      if (event.type === 'PRODUCTION_CLOCK_SYNC' && clk) {
        const srvNow = event.serverNowMs || clk.serverNowMs;
        if (srvNow) {
          serverTimeOffsetMsRef.current = srvNow - Date.now();
        }
        const computed = computeAuthoritativeClock(clk, Date.now() + serverTimeOffsetMsRef.current);
        setClockSyncInfo({
          synced: true,
          lastSyncWallMs: Date.now(),
          stateVersion: event.stateVersion ?? clk.stateVersion ?? 0,
        });

        setSimulationState((curr) => {
          if (curr.targetEnvironment !== 'PRODUCTION') return curr;
          const drift = Math.abs((curr.config?.simulatedSecondsOfDay ?? 0) - computed.simulatedSecondsOfDay);
          const runningChanged = Boolean(curr.isRunning) !== Boolean(computed.isRunning);
          const speedChanged = Number(curr.simulationSpeed || 1) !== Number(computed.simulationSpeed || 1);
          const dayChanged = Number(curr.config?.simulatedDayCount || 1) !== Number(computed.simulatedDayCount || 1);
          const dateMismatch = curr.config?.simulatedDate !== todayStr;

          if (!runningChanged && !speedChanged && !dayChanged && !dateMismatch && drift <= 1.2) {
            return curr;
          }

          return {
            ...curr,
            isRunning: computed.isRunning,
            simulationSpeed: computed.simulationSpeed,
            timeSeconds: computed.timeSeconds,
            config: {
              ...curr.config,
              simulatedDate: todayStr,
              simulatedDayCount: computed.simulatedDayCount,
              simulatedSecondsOfDay: computed.simulatedSecondsOfDay,
            },
          };
        });
      } else if (event.type === 'PRODUCTION_STATE_UPDATE' && event.state) {
        const remote = event.state;
        const incomingVersion = Number(remote.stateVersion || 0);
        setClockSyncInfo((prev) => ({
          synced: true,
          lastSyncWallMs: Date.now(),
          stateVersion: Math.max(prev.stateVersion, incomingVersion),
        }));

        setSimulationState((curr) => {
          if (curr.targetEnvironment !== 'PRODUCTION') return curr;
          // Apply authoritative config, stations, customConnections, and clock status immediately
          const isResetEvent = event.reason === 'RESET';
          const nextState: PlantSimulationState = {
            ...curr,
            ...remote,
            targetEnvironment: 'PRODUCTION',
            config: {
              ...curr.config,
              ...(remote.config || {}),
              simulatedDate: todayStr,
            },
            stations: remote.stations || curr.stations,
            customConnections: remote.customConnections ?? curr.customConnections,
            entities: isResetEvent
              ? remote.entities || []
              : curr.entities.length > 0 && (!remote.entities || remote.entities.length === 0)
              ? curr.entities
              : remote.entities || curr.entities,
            stateVersion: incomingVersion || (curr.stateVersion || 0) + 1,
          };
          return nextState;
        });

        if (event.reason === 'PROPOSAL_APPROVED') {
          setSweepToast('Live Sync: Approved Shift & Logistics / Layout change applied across all terminals!');
          setTimeout(() => setSweepToast(null), 4000);
          loadChangeRequests();
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [authSession.isAuthenticated, authSession.environment, authSession.operator?.organisationId]);

  // Centralized confirmed action executor: calls server-authoritative API with live client snapshot
  const handleExecuteConfirmedAction = async () => {
    if (!confirmModal) return;
    const { action } = confirmModal;
    setIsProcessingAction(true);

    const isProduction = authSession.environment === 'PRODUCTION';
    const orgId = authSession.operator?.organisationId || 'iiests-mech';
    const adminEmail = authSession.operator?.email;
    const adminBadge = authSession.operator?.badgeId;
    const liveSnapshot: PlantSimulationState = {
      ...stateRef.current,
      targetEnvironment: isProduction ? 'PRODUCTION' : authSession.environment,
      activeOperatorName: authSession.operator?.name || 'Plant Operator',
      _savedWallTime: Date.now(),
    };
    lastLocalMutationRef.current = Date.now();

    try {
      if (isProduction && isAdmin) {
        // PRODUCTION: execute through server-authoritative controller with live state snapshot
        const res = await apiClient.controlProductionTwin(action, orgId, adminEmail, adminBadge, {
          currentState: liveSnapshot,
          operatorName: authSession.operator?.name || adminEmail,
        });
        if (res.success && res.state) {
          const serverState = res.state;
          let committedNext: PlantSimulationState | null = null;

          if (action === 'RESET') {
            setIsShiftSummaryOpen(false);
            const resetConfig = {
              ...liveSnapshot.config,
              ...(serverState.config || {}),
              shiftDurationHours: serverState.config?.shiftDurationHours ?? liveSnapshot.config.shiftDurationHours ?? 8,
              shiftStartHour: serverState.config?.shiftStartHour ?? liveSnapshot.config.shiftStartHour ?? 8,
              dailyTargetUnits: serverState.config?.dailyTargetUnits ?? liveSnapshot.config.dailyTargetUnits ?? 120,
              shiftClosedForDayCount: undefined,
              arrearsUnits: 0,
              isShiftOpen: true,
            };
            committedNext = {
              ...createInitialPlantState(resetConfig, false),
              targetEnvironment: 'PRODUCTION',
              _serverSavedTimestamp: serverState._serverSavedTimestamp || Date.now(),
              _savedWallTime: Date.now(),
            };
            setSimulationState(committedNext);
            try {
              localStorage.removeItem('aerotwin_saved_simulation_full');
              localStorage.removeItem(`aerotwin_tenant_state_${orgId}`);
              flushStateToStorage(committedNext, true);
            } catch {}
          } else if (action === 'ADVANCE_DAY') {
            let updated = advanceToNextDay(liveSnapshot);
            if (serverState.config) {
              const resolvedArrears = serverState.config.arrearsUnits ?? updated.config.arrearsUnits;
              const resolvedHistory = Array.isArray(updated.performanceHistory)
                ? updated.performanceHistory.map((row, idx, arr) =>
                    idx >= arr.length - 2
                      ? { ...row, arrearsBacklog: resolvedArrears, cumulativeBacklog: resolvedArrears }
                      : row
                  )
                : updated.performanceHistory;
              updated = {
                ...updated,
                targetEnvironment: 'PRODUCTION',
                completedCount: 0,
                rejectedCount: 0,
                timeSeconds: 0,
                config: {
                  ...updated.config,
                  ...serverState.config,
                  arrearsUnits: resolvedArrears,
                  shiftClosedForDayCount: undefined,
                },
                performanceHistory: resolvedHistory,
                _serverSavedTimestamp: serverState._serverSavedTimestamp || Date.now(),
                _savedWallTime: Date.now(),
              };
            }
            committedNext = updated;
            setSimulationState(committedNext);
            flushStateToStorage(committedNext, true);
          } else {
            // START / PAUSE: NEVER rewind live clock/stations/entities/config to stale disk state!
            const useServer =
              serverState.stations &&
              serverState.config &&
              (serverState.config.simulatedDayCount > liveSnapshot.config.simulatedDayCount ||
                (serverState.config.simulatedDayCount === liveSnapshot.config.simulatedDayCount &&
                  (serverState.timeSeconds ?? 0) > liveSnapshot.timeSeconds + 2));

            const base = useServer ? serverState : liveSnapshot;
            const nextStartOrPauseState: PlantSimulationState = {
              ...base,
              isRunning: action === 'START',
              targetEnvironment: 'PRODUCTION',
              activeOperatorName: authSession.operator?.name || base.activeOperatorName || 'Plant Operator',
              _serverSavedTimestamp: serverState._serverSavedTimestamp || Date.now(),
              _savedWallTime: Date.now(),
            };
            committedNext = nextStartOrPauseState;
            setSimulationState(nextStartOrPauseState);
            flushStateToStorage(nextStartOrPauseState, false);
          }

          setSweepToast(`✅ Server Clock Action [${action}] committed to all nodes.`);
        } else if (res.statusCode && res.statusCode >= 400) {
          setSweepToast(`❌ Action Rejected (${res.statusCode}): ${res.error || res.message || 'Authorization error'}`);
        } else {
          applyLocalSimulationAction(action);
        }
      } else {
        applyLocalSimulationAction(action);
      }
    } catch {
      applyLocalSimulationAction(action);
    } finally {
      setIsProcessingAction(false);
      setConfirmModal(null);
      setTimeout(() => setSweepToast(null), 4000);
    }
  };

  const applyLocalSimulationAction = (action: 'START' | 'PAUSE' | 'RESET' | 'ADVANCE_DAY') => {
    const activeEnv = authSession.environment || 'PRODUCTION';
    const orgId = authSession.operator?.organisationId || 'iiests-mech';

    if (action === 'START' || action === 'PAUSE') {
      const nextRunning = action === 'START';
      setSimulationState(prev => {
        const updated: PlantSimulationState = {
          ...prev,
          isRunning: nextRunning,
          targetEnvironment: activeEnv,
          activeOperatorName: authSession.operator?.name || 'Plant Operator',
          _savedWallTime: Date.now(),
        };
        if (canPersistToProductionStore(activeEnv, updated.targetEnvironment)) {
          try {
            localStorage.setItem(`aerotwin_tenant_state_${orgId}`, JSON.stringify(updated));
            localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(updated));
            apiClient.saveTenantState(orgId, updated);
          } catch {}
        }
        return updated;
      });
    } else if (action === 'RESET') {
      setIsShiftSummaryOpen(false);
      const todayStr = getTodayCalendarDateString();
      setSimulationState(prev => {
        const startHr = prev.config.shiftStartHour ?? 8;
        const resetConfig = {
          ...prev.config,
          simulatedDate: todayStr,
          simulatedDayCount: 1,
          simulatedSecondsOfDay: startHr * 3600,
          shiftDurationHours: prev.config.shiftDurationHours ?? 8,
          dailyTargetUnits:
            prev.config.dailyTargetUnits === 360 && prev.config.dailyRmPerTruck === 120
              ? 120
              : (prev.config.dailyTargetUnits ?? 120),
          arrearsUnits: 0,
          completedToday: 0,
          completedCumulative: 0,
          energyConsumedTodayKwh: 0,
          workerFatiguePercentage: 5,
          isShiftOpen: true,
          shiftClosedForDayCount: undefined,
          trucks: {
            rm1: { ...prev.config.trucks.rm1, unitsLeftToUnload: prev.config.dailyRmPerTruck, hasArrived: false, isUnloading: false },
            rm2: { ...prev.config.trucks.rm2, unitsLeftToUnload: prev.config.dailyRmPerTruck, hasArrived: false, isUnloading: false },
            rm3: { ...prev.config.trucks.rm3, unitsLeftToUnload: prev.config.dailyRmPerTruck, hasArrived: false, isUnloading: false },
          },
        };
        const next: PlantSimulationState = {
          ...createInitialPlantState(resetConfig, false),
          targetEnvironment: activeEnv,
        };
        if (canPersistToProductionStore(activeEnv, next.targetEnvironment)) {
          try {
            localStorage.removeItem('aerotwin_saved_simulation_full');
            localStorage.removeItem(`aerotwin_tenant_state_${orgId}`);
            apiClient.saveTenantState(orgId, next);
          } catch {}
        } else {
          try {
            localStorage.setItem(resolveEnvironmentStorageKey(activeEnv, orgId), JSON.stringify(next));
          } catch {}
        }
        return next;
      });
    } else if (action === 'ADVANCE_DAY') {
      setSimulationState(prev => {
        const next: PlantSimulationState = {
          ...advanceToNextDay(prev),
          targetEnvironment: activeEnv,
        };
        if (canPersistToProductionStore(activeEnv, next.targetEnvironment)) {
          try {
            localStorage.setItem(`aerotwin_tenant_state_${orgId}`, JSON.stringify(next));
            localStorage.setItem('aerotwin_saved_simulation_full', JSON.stringify(next));
            apiClient.saveTenantState(orgId, next);
          } catch {}
        }
        return next;
      });
    }
  };

  const handleTogglePlay = () => {
    const isProduction = authSession.environment === 'PRODUCTION';

    // Only designated admins can stop/pause the simulation in Production mode
    if (isProduction && simulationState.isRunning && !isAdmin) {
      setSweepToast(
        'Action Blocked: Only authorized System Administrators (Sayandip Mallick, Nilesh Banik, Soumyajit Chakraborty, Chitrayan Biswas) can stop the live physical twin in Production mode. In Simulation or Historical mode, all operators have full control.'
      );
      return;
    }

    const action = simulationState.isRunning ? 'PAUSE' : 'START';
    setConfirmModal({
      isOpen: true,
      action,
      title: action === 'START' ? 'Start Digital Twin Simulation' : 'Pause Digital Twin Simulation',
      description: action === 'START'
        ? `Are you sure you want to start the digital twin simulation clock? In Production mode, this synchronizes the real-time simulation clock across all 4 admin terminals and active operators.`
        : `Are you sure you want to pause the digital twin simulation clock? This will halt conveyor flow and CNC operations across all connected terminals.`,
      confirmLabel: action === 'START' ? 'Start Clock' : 'Pause Clock',
      isDestructive: action === 'PAUSE',
    });
  };

  const handleSpeedChange = (speed: number) => {
    if (!modePermissions.canChangeSpeed) {
      setSweepToast(
        'Action Blocked: Changing simulation speed is restricted to System Administrators in Live Production mode.'
      );
      setTimeout(() => setSweepToast(null), 4000);
      return;
    }
    const next: PlantSimulationState = { ...stateRef.current, simulationSpeed: speed };
    setSimulationState(next);
    if (authSession.environment === 'PRODUCTION' && isAdmin) {
      const orgId = authSession.operator?.organisationId || 'iiests-mech';
      apiClient
        .controlProductionTwin('SET_SPEED', orgId, authSession.operator?.email, authSession.operator?.badgeId, {
          speed,
          currentState: next,
          operatorName: authSession.operator?.name,
        })
        .catch(() => {});
    } else {
      flushStateToStorage(next, true);
    }
  };

  const handleStep = () => {
    if (!modePermissions.canStep) {
      setSweepToast(
        'Action Blocked: Step Forward (+1s) is restricted to System Administrators in Live Production mode.'
      );
      setTimeout(() => setSweepToast(null), 4000);
      return;
    }
    setSimulationState(prev => tickSimulation({ ...prev, isRunning: true }, 1.0));
  };

  const handleReset = () => {
    const isProduction = authSession.environment === 'PRODUCTION';

    // Only designated admins can reset the simulation in Production mode
    if (isProduction && !isAdmin) {
      setSweepToast(
        'Reset Blocked: Only authorized System Administrators can reset the digital twin simulation in Production mode. In Simulation and Historical modes, any operator can reset.'
      );
      return;
    }

    const startTimeFormatted = formatHourOfDay(simulationState.config.shiftStartHour ?? 8);
    setConfirmModal({
      isOpen: true,
      action: 'RESET',
      title: 'Reset Digital Twin System',
      description: `WARNING: Resetting will revert the digital twin to Day 1 (${startTimeFormatted}), clear active entities on conveyors, restore raw material trucks to full capacity, and clear WIP queues. This action is logged in the permanent audit trail.`,
      confirmLabel: 'Confirm Reset',
      isDestructive: true,
    });
  };

  const handleRequestAdvanceDay = () => {
    if (!isAdmin) {
      setSweepToast('Action Blocked: Only authorized System Administrators can advance the plant day.');
      return;
    }

    const live = stateRef.current;
    const currentDay = live.config.simulatedDayCount || 1;
    const nextDay = currentDay + 1;
    const startTimeFormatted = formatHourOfDay(live.config.shiftStartHour ?? 8);
    const arrearsProjection = computeAdvanceDayArrears({
      dailyTargetUnits: live.config.dailyTargetUnits,
      completedCount: live.completedCount,
      arrearsUnits: live.config.arrearsUnits,
      simulatedDayCount: currentDay,
      shiftClosedForDayCount: live.config.shiftClosedForDayCount,
      trucks: live.config.trucks,
    });
    const settlementNote = arrearsProjection.alreadySettledAtShiftClose
      ? `• Day ${currentDay} shift close already settled arrears (${arrearsProjection.newArrears} units, no double-count)`
      : `• Completed Today: ${live.completedCount} / Target: ${arrearsProjection.todayTarget} u → Day ${nextDay} Arrears Backlog: ${arrearsProjection.newArrears} units`;

    setConfirmModal({
      isOpen: true,
      action: 'ADVANCE_DAY',
      title: `Advance Plant to Day ${nextDay}`,
      description: `Advancing to Day ${nextDay} will:
${settlementNote}
• Reset the shift clock to ${startTimeFormatted} for Day ${nextDay}
• Dispatch fresh raw material infeed trucks (based on enabled line quotas)
• Increment the plant calendar monotonically (Day ${currentDay} → Day ${nextDay})
• Re-sync all connected terminals to the unified Day ${nextDay} shift.`,
      confirmLabel: `Advance to Day ${nextDay}`,
      isDestructive: false,
    });
  };

  const handleSelectUnloadingMode = (
    mode: 'MANUAL_HUMAN' | 'FORKLIFT' | 'OVERHEAD_CRANE',
    line?: 'RM1' | 'RM2' | 'RM3'
  ) => {
    const prev = stateRef.current;
    const nextConfig = { ...prev.config };
    if (line === 'RM1') {
      nextConfig.trucks = {
        ...nextConfig.trucks,
        rm1: { ...nextConfig.trucks.rm1, unloadingMode: mode },
      };
    } else if (line === 'RM2') {
      nextConfig.trucks = {
        ...nextConfig.trucks,
        rm2: { ...nextConfig.trucks.rm2, unloadingMode: mode },
      };
    } else if (line === 'RM3') {
      nextConfig.trucks = {
        ...nextConfig.trucks,
        rm3: { ...nextConfig.trucks.rm3, unloadingMode: mode },
      };
    } else {
      nextConfig.unloadingMode = mode;
      nextConfig.trucks = {
        ...nextConfig.trucks,
        rm1: { ...nextConfig.trucks.rm1, unloadingMode: mode },
        rm2: { ...nextConfig.trucks.rm2, unloadingMode: mode },
        rm3: { ...nextConfig.trucks.rm3, unloadingMode: mode },
      };
    }
    const next = updatePlantOperationalConfig(prev, nextConfig);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleToggleManualStop = (stationId: string) => {
    const next = toggleStationManualStop(stateRef.current, stationId);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const [failureNotification, setFailureNotification] = useState<string | null>(null);

  const handleInjectFault = (stationId: string, fault: FaultType) => {
    const next = injectPlantFault(stateRef.current, stationId, fault);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleRepair = (stationId: string) => {
    const next = performStationMaintenance(stateRef.current, stationId);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleRandomizeFailure = () => {
    const res = triggerRandomMachineFailure(stateRef.current);
    if (res) {
      setFailureNotification(`⚠️ Random Failure Triggered: ${res.fault.replace(/_/g, ' ')} on ${res.stationName}`);
      setTimeout(() => setFailureNotification(null), 5000);
      setSimulationState(res.state);
      flushStateToStorage(res.state, true);
    } else {
      setFailureNotification(`ℹ️ All operating machines are already running under simulated fault conditions.`);
      setTimeout(() => setFailureNotification(null), 3000);
    }
  };

  const handleRepairAll = () => {
    const updated = clearAllStationFaults(stateRef.current);
    setFailureNotification(`✅ Restored all plant equipment to nominal operating status.`);
    setTimeout(() => setFailureNotification(null), 4000);
    setSimulationState(updated);
    flushStateToStorage(updated, true);
  };

  const handleToggleRandomFailures = () => {
    const prev = stateRef.current;
    const nextVal = !prev.config.randomFailuresEnabled;
    setFailureNotification(nextVal ? `⚡ Stochastic Failure Simulation Enabled (MTBF: ${prev.config.mtbfHours}h)` : `🛑 Stochastic Machine Failures Paused`);
    setTimeout(() => setFailureNotification(null), 3500);
    const next: PlantSimulationState = {
      ...prev,
      config: {
        ...prev.config,
        randomFailuresEnabled: nextVal,
      },
    };
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleAutoBalance = () => {
    const prev = stateRef.current;
    const stations: PlantSimulationState['stations'] = { ...prev.stations };
    for (const id of Object.keys(stations)) {
      const st = stations[id];
      if (st.type.includes('cnc')) {
        stations[id] = { ...st, nominalProcessingTime: 5.2 };
      }
    }
    const next: PlantSimulationState = { ...prev, stations };
    setSimulationState(next);
    flushStateToStorage(next, true);
    setSweepToast('⚡ CNC station cycle times balanced & saved.');
    setTimeout(() => setSweepToast(null), 3000);
  };

  const handleInjectExternalTelemetry = (payload: any) => {
    if (!payload?.stationId || !simulationState.stations[payload.stationId]) return;
    setSimulationState(prev => {
      const st = prev.stations[payload.stationId];
      if (!st) return prev;
      return {
        ...prev,
        stations: {
          ...prev.stations,
          [payload.stationId]: {
            ...st,
            sensors: {
              ...st.sensors,
              ...(payload.sensors || {}),
            },
          },
        },
      };
    });
  };

  const activeFaultCount = Object.values(simulationState.stations).filter(
    s => s.activeFault !== 'NONE'
  ).length;

  const handleSaveConfig = (partial: any) => {
    const clean = sanitizeConfigProposal(partial || {});
    const next = updatePlantOperationalConfig(stateRef.current, clean);
    setSimulationState(next);
    flushStateToStorage(next, true, { bumpVersion: true, broadcastReason: 'CONFIG_SAVED' });
    setSweepToast('✅ Operational parameters saved and synced across terminals.');
    setTimeout(() => setSweepToast(null), 3500);
  };

  const clockData = formatSimulatedClock(
    simulationState.config.simulatedSecondsOfDay,
    simulationState.config.simulatedDate,
    simulationState.config.simulatedDayCount
  );

  const currentHour = (simulationState.config.simulatedSecondsOfDay / 3600) % 24;
  const shiftStart = simulationState.config.shiftStartHour ?? 8;
  const shiftDuration = simulationState.config.shiftDurationHours ?? 8;
  const shiftElapsedHours = Math.max(0, currentHour - shiftStart);
  const isShiftActive = shiftElapsedHours >= 0 && shiftElapsedHours < shiftDuration;
  const shiftStartFormatted = formatHourOfDay(shiftStart);
  const shiftEndFormatted = formatHourOfDay(shiftStart + shiftDuration);
  const lunchHourStart = simulationState.config.lunchBreakStartHour ?? 13.0;
  const lunchHourEnd = lunchHourStart + (simulationState.config.lunchBreakDurationMinutes ?? 60) / 60;
  const lunchStartFormatted = formatHourOfDay(lunchHourStart);
  const lunchEndFormatted = formatHourOfDay(lunchHourEnd);

  const selectedStation = selectedStationId ? simulationState.stations[selectedStationId] : null;

  const handleSkipHours = (hours: number) => {
    const next = skipSimulationHours(stateRef.current, hours);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleJumpToLunch = () => {
    const prev = stateRef.current;
    const hr = (prev.config.simulatedSecondsOfDay / 3600) % 24;
    const lunchHour = prev.config.lunchBreakStartHour ?? 13.0;
    if (hr < lunchHour) {
      const next = skipSimulationHours(prev, lunchHour - hr);
      setSimulationState(next);
      flushStateToStorage(next, true);
    }
  };

  const handleJumpToEndOfShift = () => {
    const prev = stateRef.current;
    const hr = (prev.config.simulatedSecondsOfDay / 3600) % 24;
    const shiftEnd = prev.config.shiftStartHour + prev.config.shiftDurationHours;
    if (hr < shiftEnd) {
      const next = skipSimulationHours(prev, shiftEnd - hr);
      setSimulationState(next);
      flushStateToStorage(next, true);
    }
  };

  const handleDateChange = (newDate: string) => {
    if (!newDate) return;
    const todayStr = getTodayCalendarDateString();
    const check = validateModeDate(authSession.environment, newDate, todayStr);
    if (!check.valid) {
      setSweepToast(check.reason || 'Date selection not permitted in this mode.');
      setTimeout(() => setSweepToast(null), 4000);
      return;
    }
    const next = updateSimulationDate(stateRef.current, check.effectiveDate);
    setSimulationState(next);
    flushStateToStorage(next, true);
  };

  const handleSetConveyorMode = (mode: 'STEADY_CONTINUOUS_FLOW' | 'DEMAND_PULL') => {
    if (!modePermissions.canDirectChangeConveyor) {
      const label = mode === 'STEADY_CONTINUOUS_FLOW' ? 'Steady Continuous Flow' : 'Demand Pull (JIT)';
      handleParameterApprovalRequest(
        { conveyorDispatchMode: mode },
        `Conveyor Dispatch Mode Change → ${label}`,
        `Operator requested switching live Production conveyor dispatch mode to ${label}.`,
        'CONVEYOR_DISPATCH'
      );
      return;
    }
    handleSaveConfig({ conveyorDispatchMode: mode });
  };

  const handleApplyCustomLayout = (blocks: CustomBlock[], connections: CustomConnection[]) => {
    if (!modePermissions.canDirectApplyLayout) {
      handleProposeCustomLayout(
        blocks,
        connections,
        `Custom Plant Layout Proposal (${blocks.length} Blocks, ${connections.length} Wires)`,
        'Proposed layout modification in Live Production mode. Stored entities remain preserved once approved.'
      );
      return;
    }
    const next = applyCustomLayoutToPlantTwin(stateRef.current, blocks, connections);
    setSimulationState(next);
    flushStateToStorage(next, true, { bumpVersion: true, broadcastReason: 'LAYOUT_APPLIED' });
    setSweepToast(
      authSession.environment === 'PRODUCTION'
        ? `Custom layout applied to Live Production Twin (${blocks.length} blocks) — stored entities preserved!`
        : `Custom layout applied to ${authSession.environment} Physical Plant Twin (${blocks.length} blocks)!`
    );
    setTimeout(() => setSweepToast(null), 4500);
  };

  // If operator is not authenticated, render the industry-standard Operator Login Portal
  if (!authSession.isAuthenticated) {
    return (
      <OperatorLoginPortal
        onLogin={handleLogin}
        defaultOrganisation="Mechanical Engg. Dept., IIESTS"
      />
    );
  }

  return (
    <div className="min-h-screen w-full max-w-full bg-slate-950 text-slate-100 flex flex-col font-sans overflow-x-hidden">
      {/* Top Application Header */}
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur-md sticky top-0 z-30 px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 w-full max-w-full">
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <div className="p-2 bg-gradient-to-tr from-cyan-600 to-indigo-600 rounded-xl shadow-lg shadow-cyan-950/50 text-white shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base font-bold tracking-tight text-white flex items-center gap-1.5">
                <span>DigiTwin</span>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-semibold">
                  v2.8
                </span>
              </h1>
              <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[11px] shadow-sm">
                <span className="text-slate-300 font-semibold tracking-wide">
                  {authSession.operator.organisation || 'Mechanical Engg. Dept., IIESTS'}
                </span>
                <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">
                  TENANT DB ACTIVE
                </span>
              </div>
              {/* Firebase Cloud Real-Time Persistence Badge */}
              <div
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                  firebaseQuotaInfo.quotaExceeded
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : firebaseConnected
                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                    : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                }`}
                title={
                  firebaseQuotaInfo.quotaExceeded
                    ? `Cloud Firestore daily Spark quota reached on ${firebaseQuotaInfo.projectId} (resets next day). Local DB & SSE active.`
                    : `Google Cloud Storage & Firestore Linked (Project: ${firebaseQuotaInfo.projectId})`
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    firebaseQuotaInfo.quotaExceeded
                      ? 'bg-amber-400'
                      : firebaseConnected
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-rose-500'
                  }`}
                />
                <span>{firebaseQuotaInfo.quotaExceeded ? 'CLOUD QUOTA PAUSED (LOCAL ACTIVE)' : 'FIREBASE CLOUD'}</span>
              </div>
              {/* Environment Indicator Pill */}
              <div
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                  authSession.environment === 'PRODUCTION'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/40'
                    : authSession.environment === 'HISTORICAL'
                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/40'
                    : 'bg-cyan-500/10 text-cyan-300 border-cyan-500/40'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${
                  authSession.environment === 'PRODUCTION' ? 'bg-emerald-400 animate-ping' : authSession.environment === 'HISTORICAL' ? 'bg-amber-400' : 'bg-cyan-400'
                }`} />
                <span>{authSession.environment}</span>
              </div>
            </div>
            <p className="text-xs text-slate-400 hidden sm:block">
              Industrial Digital Twin & Discrete Event Simulator • Certified Precision Engineering
            </p>
          </div>
        </div>

        {/* Global Live Indicators & Navigation Triggers */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-end">
          {/* Quick Entity Manifest Inspection Trigger */}
          <button
            onClick={() => setInspectionStationId('inventory_rm1')}
            className="px-2.5 py-1.5 bg-gradient-to-r from-cyan-600/20 via-slate-800 to-indigo-600/20 hover:from-cyan-600/40 hover:to-indigo-600/40 text-cyan-300 border border-cyan-500/40 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Inspect currently queued entities, material barcodes, lot numbers, and dwell times across Inventory, Converge, and Dispatch blocks"
          >
            <Boxes className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden xl:inline">Entity Manifest</span>
            <span className="xl:hidden">Manifest</span>
          </button>

          {/* Active Alerts Pill */}
          {activeFaultCount > 0 ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1 bg-rose-500/10 border border-rose-500/40 rounded-lg text-rose-300 text-xs font-semibold animate-pulse">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
              <span>{activeFaultCount} Fault</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-1 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-300 text-xs font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>Nominal</span>
            </div>
          )}

          {/* Daily Shift Summary Report Trigger */}
          <button
            onClick={() => setIsShiftSummaryOpen(true)}
            className="px-2.5 py-1.5 bg-gradient-to-r from-amber-600/30 via-slate-800 to-amber-700/30 hover:from-amber-600/50 hover:to-amber-700/50 text-amber-300 border border-amber-500/50 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Open Daily Shift Summary Report (Major maintenance events, total kWh energy consumed, and cumulative RUL reduction)"
          >
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden lg:inline">Shift Summary Report</span>
            <span className="lg:hidden">Report</span>
            <span className="text-[10px] bg-amber-950 px-1.5 py-0.2 rounded font-mono text-amber-400">
              ₹ & kWh
            </span>
          </button>

          {/* AI Plant Co-Pilot Modal Trigger */}
          <button
            onClick={() => setIsAIChatbotOpen(true)}
            className="px-2.5 py-1.5 bg-gradient-to-r from-purple-600 via-indigo-600 to-cyan-600 hover:from-purple-500 hover:to-cyan-500 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-purple-950/50 transition border border-purple-400/40"
            title="Chat with DigiTwin AI Co-Pilot about plant health, active faults, bottlenecks, and solutions"
          >
            <Bot className="w-3.5 h-3.5 text-cyan-200" />
            <span className="hidden sm:inline">AI Co-Pilot</span>
            <span className="sm:hidden">AI</span>
          </button>

          {/* Employee Setup Trigger */}
          <button
            onClick={() => setIsEmployeeModalOpen(true)}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-indigo-300 border border-indigo-500/40 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Configure employee roster, wage rates, roles, and station assignments"
          >
            <Users className="w-3.5 h-3.5 text-indigo-400" />
            <span className="hidden md:inline">Employees ({employees.length})</span>
            <span className="md:hidden">Staff ({employees.length})</span>
          </button>

          {/* Plant Operational Config Trigger */}
          <button
            onClick={() => setIsConfigModalOpen(true)}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/40 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Configure Shift Duration, Truck Delivery Schedule, Barehand Unloading, and Machining Times"
          >
            <Sliders className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden md:inline">Shift & Logistics</span>
            <span className="md:hidden">Config</span>
          </button>

          {/* QC Subsystem Quick Trigger Button */}
          <button
            onClick={() => setIsQCModalOpen(true)}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Inspect Quality Control Multi-Stage Subsystem (Check I, II, Rework, III)"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden xl:inline">QC Subsystem & Rework</span>
            <span className="xl:hidden">QC Subsystem</span>
            <span className="text-[10px] bg-emerald-950 px-1.5 py-0.2 rounded font-mono text-emerald-400">
              {simulationState.stations['qc_rm1']?.qcSubsystem?.firstPassYield ?? 88}%
            </span>
          </button>

          {/* Material Traceability & Excel CSV Export */}
          <button
            onClick={() => setIsTraceabilityModalOpen(true)}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow"
            title="Material Traceability Journey Ledger - Track every raw material entry & timing and export to Excel CSV"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden lg:inline">Traceability & Export (.csv)</span>
            <span className="lg:hidden">Traceability</span>
            <span className="text-[10px] bg-amber-950 px-1.5 py-0.2 rounded font-mono text-amber-400">
              CSV
            </span>
          </button>

          {/* Guide / Documentation Modal Trigger */}
          <button
            onClick={() => setIsGuideOpen(true)}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow transition border border-slate-700"
          >
            <BookOpen className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden md:inline">Data Guide</span>
            <span className="md:hidden">Guide</span>
          </button>

          {/* Admin Governance & Parameter Approvals Modal Trigger */}
          <button
            onClick={() => { loadChangeRequests(); setIsApprovalsModalOpen(true); }}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition shadow border ${
              isAdmin
                ? 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white border-indigo-400/50'
                : 'bg-slate-800 hover:bg-slate-700 text-indigo-300 border-indigo-500/40'
            }`}
            title="Designated Admin Governance & Parameter Change Proposals"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden sm:inline">Admin Approvals</span>
            <span className="sm:hidden">Admin</span>
            {changeRequests.filter(r => r.status === 'PENDING_ADMIN_APPROVAL').length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-amber-500 text-slate-950 font-bold animate-pulse">
                {changeRequests.filter(r => r.status === 'PENDING_ADMIN_APPROVAL').length}
              </span>
            )}
          </button>

          {/* Operator Profile Chip, Change Password & Sign Out */}
          <div className="flex items-center gap-1.5 bg-slate-950/80 border border-slate-800 px-2 py-1 rounded-xl">
            <div className="flex items-center gap-1.5 text-xs">
              <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-cyan-600 to-indigo-600 flex items-center justify-center text-white text-[10px] font-bold">
                {authSession.operator.name.split(' ').map(n => n[0]).join('')}
              </div>
              <div className="hidden sm:block text-left leading-tight">
                <div className="font-semibold text-white text-[11px] truncate max-w-[110px]">
                  {authSession.operator.name}
                </div>
                <div className="text-[9px] text-slate-400 font-mono truncate max-w-[110px]">
                  {authSession.operator.badgeId}
                </div>
              </div>
            </div>
            <button
              onClick={() => {
                setChangePwdStatus(null);
                setChangePwdForm({ currentPassword: '', newPassword: '', confirmNewPassword: '' });
                setIsChangePasswordOpen(true);
              }}
              className="p-1 text-slate-400 hover:text-cyan-300 hover:bg-cyan-500/10 rounded transition"
              title="Change Account Password"
              aria-label="Change Password"
            >
              <KeyRound className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleSignOut}
              className="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded transition"
              title="Sign Out of DigiTwin Operator Portal"
              aria-label="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Bank-Grade Synchronized Session & Authoritative Clock Strip */}
      <div className="bg-slate-950/95 border-b border-slate-800/90 px-3 sm:px-4 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2 font-mono">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 text-slate-300">
            <Radio
              className={`w-3.5 h-3.5 ${
                authSession.environment === 'PRODUCTION'
                  ? 'text-emerald-400 animate-pulse'
                  : authSession.environment === 'HISTORICAL'
                  ? 'text-amber-400'
                  : 'text-cyan-400'
              }`}
            />
            <span className="font-bold text-white">
              {authSession.environment === 'PRODUCTION'
                ? 'LIVE PRODUCTION CLOCK (SYNCHRONIZED)'
                : authSession.environment === 'HISTORICAL'
                ? 'HISTORICAL REPLAY DB (PAST DATES ONLY)'
                : 'SIMULATION SANDBOX DB (ANY DATE)'}
            </span>
          </div>
          <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-cyan-300 font-bold">
            {clockData.timeStr} • {simulationState.config.simulatedDate} • Day {simulationState.config.simulatedDayCount}
          </span>
          {authSession.environment === 'PRODUCTION' && (
            <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-950/80 border border-emerald-700/70 text-emerald-300">
              {clockSyncInfo.synced ? 'SERVER TIME LOCKED' : 'SYNCING SERVER CLOCK...'} • {simulationState.simulationSpeed}x
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-slate-400">
          <span>
            Session Active:{' '}
            <strong className="text-slate-200">
              {String(Math.floor(sessionElapsedSec / 60)).padStart(2, '0')}:
              {String(sessionElapsedSec % 60).padStart(2, '0')}
            </strong>
          </span>
          <span className="hidden md:inline">•</span>
          <span className="hidden md:inline text-slate-400">
            DB Partition: <strong className="text-cyan-300">{authSession.environment}_DB</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              setChangePwdStatus(null);
              setChangePwdForm({ currentPassword: '', newPassword: '', confirmNewPassword: '' });
              setIsChangePasswordOpen(true);
            }}
            className="text-cyan-400 hover:text-cyan-300 underline font-sans text-[11px]"
          >
            Change Password
          </button>
        </div>
      </div>

      {/* Firestore Spark Daily Quota Notice Banner */}
      {firebaseQuotaInfo.quotaExceeded && !quotaBannerDismissed && (
        <div className="bg-amber-950/90 border-b border-amber-600/50 px-4 py-2 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              <strong>Cloud Firestore Free-Tier Quota Exceeded:</strong> Daily write limit reached for project{' '}
              <span className="font-mono text-amber-300">{firebaseQuotaInfo.projectId}</span> (resets next day). Cloud retries are paused automatically; all plant telemetry, admin controls, and SSE sync continue via local persistent storage.{' '}
              <a
                href={firebaseQuotaInfo.pricingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-amber-300 hover:text-white ml-1"
              >
                Spark Quota Details
              </a>
              {' • '}
              <a
                href={firebaseQuotaInfo.consoleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-amber-300 hover:text-white"
              >
                Open Firestore Database
              </a>
            </span>
          </div>
          <button
            onClick={() => setQuotaBannerDismissed(true)}
            className="text-amber-300 hover:text-white px-2 py-0.5 rounded hover:bg-amber-900/60 font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sweep Toast / Admin Guard Banner */}
      {sweepToast && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 max-w-xl w-[92%] bg-slate-900 border border-amber-500/80 rounded-xl px-4 py-3 text-amber-200 text-xs shadow-2xl flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{sweepToast}</span>
          </div>
          <button
            onClick={() => setSweepToast(null)}
            className="text-slate-400 hover:text-white px-2 py-0.5 rounded hover:bg-slate-800 text-xs font-bold"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 p-3 sm:p-4 max-w-7xl w-full mx-auto space-y-4 overflow-x-hidden">
        {/* Primary View Mode Switcher (SimEvents vs Custom Simulink Layout vs Finance & ERP vs Energy & Sustainability) */}
        <div className="flex flex-wrap items-center justify-between bg-slate-900/90 border border-slate-800 p-1.5 rounded-2xl shadow-xl gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            <button
              onClick={() => setActiveViewMode('simevents_twin')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
                activeViewMode === 'simevents_twin'
                  ? 'bg-gradient-to-r from-cyan-600 to-indigo-600 text-white shadow-lg shadow-cyan-950/50'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Cpu className="w-4 h-4 text-cyan-200" />
              <span>1. SimEvents Digital Twin (28 Stations)</span>
            </button>

            <button
              onClick={() => setActiveViewMode('custom_builder')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
                activeViewMode === 'custom_builder'
                  ? 'bg-gradient-to-r from-cyan-600 to-indigo-600 text-white shadow-lg shadow-cyan-950/50'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Compass className="w-4 h-4 text-cyan-300" />
              <span>2. Custom Layout Canvas (Simulink Drag & Drop)</span>
              <span className="text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-700 px-1.5 py-0.2 rounded-full font-mono">
                Interactive
              </span>
            </button>

            <button
              onClick={() => {
                if (!canAccessFinance) {
                  setSweepToast('Access Restricted: Finance & ERP is restricted to Admins and the ERP/MRP Plant Supervisor.');
                }
                setActiveViewMode('finance_erp');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
                activeViewMode === 'finance_erp'
                  ? 'bg-gradient-to-r from-emerald-600 to-cyan-600 text-white shadow-lg shadow-emerald-950/50'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <DollarSign className="w-4 h-4 text-emerald-300" />
              <span>3. Finance, Unit Economics & ERP (₹ INR)</span>
              {canAccessFinance ? (
                <span className="text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-700 px-1.5 py-0.2 rounded-full font-mono">
                  COGS + MRP
                </span>
              ) : (
                <span className="text-[10px] bg-amber-950 text-amber-300 border border-amber-800 px-1.5 py-0.2 rounded-full font-mono flex items-center gap-0.5">
                  <Lock className="w-2.5 h-2.5" /> Gated
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveViewMode('energy_analytics')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
                activeViewMode === 'energy_analytics'
                  ? 'bg-gradient-to-r from-amber-500 via-orange-600 to-emerald-600 text-white shadow-lg shadow-amber-950/50'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Zap className="w-4 h-4 text-amber-300" />
              <span>4. Energy Consumption & Sustainability Analytics</span>
              <span className="text-[10px] bg-amber-950 text-amber-300 border border-amber-700 px-1.5 py-0.2 rounded-full font-mono">
                kW • ₹ • CO₂
              </span>
            </button>
          </div>

          <button
            onClick={() => setIsAIChatbotOpen(true)}
            className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold shadow transition animate-pulse"
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Plant AI Co-Pilot</span>
          </button>
        </div>

        {/* VIEW 2: CUSTOM SIMULINK LAYOUT BUILDER */}
        {activeViewMode === 'custom_builder' && (
          <CustomLayoutBuilder
            currentPlantSimulationState={simulationState}
            environment={authSession.environment}
            isAdmin={isAdmin}
            onApplyLayoutToPlantTwin={handleApplyCustomLayout}
            onProposeLayoutChange={handleProposeCustomLayout}
            onSwitchToPhysicalTwinView={() => setActiveViewMode('simevents_twin')}
          />
        )}

        {/* VIEW 3: FINANCE, PER-UNIT ECONOMICS & ERP */}
        {activeViewMode === 'finance_erp' && (
          canAccessFinance ? (
            <FinanceAndERPView
              completedToday={simulationState.completedCount}
              dailyTarget={simulationState.config.dailyTargetUnits}
              employees={employees}
              scrapCountToday={simulationState.rejectedCount}
              simulatedDayCount={simulationState.config.simulatedDayCount}
              simulatedDate={simulationState.config.simulatedDate}
              currentOperator={authSession.operator}
              isAdmin={isAdmin}
            />
          ) : (
            <div className="bg-slate-900 border border-amber-900/40 rounded-2xl p-8 max-w-2xl mx-auto my-12 text-center space-y-4 shadow-2xl animate-in fade-in">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-950 border border-amber-700 flex items-center justify-center text-amber-400">
                <Lock className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-white">
                Finance & Unit Economics Restricted
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed max-w-lg mx-auto">
                Access to the Financial Breakdown, Direct Labor Costs, Machine Depreciation, Raw Material Sourcing, and Unit Economics is strictly restricted to System Administrators and the designated Plant Supervisor (ERP/MRP Lead). Normal machine operators are not authorized to view or edit financial and pricing figures.
              </p>
              <div className="pt-2">
                <button
                  onClick={() => setActiveViewMode('simevents_twin')}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold transition"
                >
                  Return to Digital Twin SCADA
                </button>
              </div>
            </div>
          )
        )}

        {/* VIEW 4: ENERGY CONSUMPTION & SUSTAINABILITY ANALYTICS */}
        {activeViewMode === 'energy_analytics' && (
          <EnergyAnalyticsView
            energy={plantEnergyAnalytics}
            simulatedSecondsOfDay={simulationState.config.simulatedSecondsOfDay}
            simulatedDate={simulationState.config.simulatedDate}
            isShiftOpen={simulationState.config.isShiftOpen}
            completedToday={simulationState.completedCount}
          />
        )}

        {/* VIEW 1: DEFAULT SIMEVENTS DISCRETE TWIN */}
        {activeViewMode === 'simevents_twin' && (
          <div className="space-y-4">
            {/* TIME NAVIGATION, DATE PICKER, SKIP HOURS & CONVEYOR MODE BAR */}
            <div className="bg-slate-900/95 border border-slate-800 p-3 rounded-2xl shadow-xl flex flex-wrap items-center justify-between gap-3 text-xs">
              {/* Starting Date Picker (Mode-Specific Rules: Production Locked to Today, Historical Strictly Past, Simulation Unrestricted) */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Starting Date:</span>
                </span>
                {authSession.environment === 'PRODUCTION' ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={getTodayCalendarDateString()}
                      disabled
                      readOnly
                      aria-label="Live Production Date (Locked to Today)"
                      className="bg-slate-950/70 border border-emerald-700/60 rounded-lg px-2.5 py-1 text-emerald-300 font-mono text-xs font-bold opacity-85 cursor-not-allowed"
                      title="Production mode is strictly locked to today's calendar date"
                    />
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-700/60 text-emerald-300 flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5" />
                      Today Locked
                    </span>
                  </div>
                ) : authSession.environment === 'HISTORICAL' ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={simulationState.config.simulatedDate || getYesterdayDateString(getTodayCalendarDateString())}
                      max={getYesterdayDateString(getTodayCalendarDateString())}
                      onChange={e => handleDateChange(e.target.value)}
                      aria-label="Historical Simulation Date (Past Dates Only)"
                      className="bg-slate-950 border border-amber-700 hover:border-amber-400 rounded-lg px-2.5 py-1 text-amber-200 font-mono text-xs font-bold focus:border-amber-400 outline-none transition cursor-pointer"
                      title="Historical mode allows only dates strictly prior to today"
                    />
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-950/70 border border-amber-700/60 text-amber-300">
                      Past Dates Only
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={simulationState.config.simulatedDate || getTodayCalendarDateString()}
                      onChange={e => handleDateChange(e.target.value)}
                      aria-label="Simulation Date (Any Date)"
                      className="bg-slate-950 border border-slate-700 hover:border-cyan-500 rounded-lg px-2.5 py-1 text-white font-mono text-xs font-bold focus:border-cyan-500 outline-none transition cursor-pointer"
                      title="Simulation mode allows choosing any past, present, or future date"
                    />
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-950/70 border border-cyan-700/60 text-cyan-300">
                      Any Date
                    </span>
                  </div>
                )}
              </div>

              {/* Skip Hours Action Group */}
              {canControlSimulationTime ? (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <FastForward className="w-3.5 h-3.5 text-amber-400" />
                    <span>Fast-Forward:</span>
                  </span>
                  <button
                    onClick={() => handleSkipHours(1)}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-mono font-bold transition shadow-sm"
                    title="Skip forward 1 operating hour"
                  >
                    +1h
                  </button>
                  <button
                    onClick={() => handleSkipHours(2)}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-mono font-bold transition shadow-sm"
                    title="Skip forward 2 operating hours"
                  >
                    +2h
                  </button>
                  <button
                    onClick={handleJumpToLunch}
                    disabled={currentHour >= lunchHourStart}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-200 border border-amber-500/30 rounded-lg text-xs font-medium transition"
                    title={`Jump to Lunch Break (${lunchStartFormatted})`}
                  >
                    Jump to Lunch ({lunchStartFormatted})
                  </button>
                  <button
                    onClick={handleJumpToEndOfShift}
                    disabled={currentHour >= (shiftStart + shiftDuration)}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-indigo-200 border border-indigo-500/30 rounded-lg text-xs font-medium transition"
                    title={`Jump to Real-Time Shift End (${shiftEndFormatted})`}
                  >
                    Jump to Shift End ({shiftEndFormatted})
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 px-2.5 py-1 bg-slate-950/80 border border-slate-800 rounded-lg text-[11px] font-mono text-slate-400">
                  <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Real-time Synchronized Pace</span>
                  <span className="text-[10px] text-amber-400 bg-amber-950/60 border border-amber-800 px-1.5 py-0.5 rounded font-sans">
                    Step / Speed / Fast-Forward Admin Only
                  </span>
                </div>
              )}

              {/* Conveyor Dispatch Mode Toggle */}
              <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1 flex-wrap">
                <span className="text-[10px] text-slate-400 px-1.5 font-semibold uppercase">Conveyor Mode:</span>
                {!modePermissions.canDirectChangeConveyor && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-700 flex items-center gap-0.5">
                    <Lock className="w-2.5 h-2.5" /> Admin Permission
                  </span>
                )}
                <button
                  onClick={() => handleSetConveyorMode('STEADY_CONTINUOUS_FLOW')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                    (simulationState.config.conveyorDispatchMode ?? 'STEADY_CONTINUOUS_FLOW') === 'STEADY_CONTINUOUS_FLOW'
                      ? 'bg-gradient-to-r from-cyan-600 to-blue-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title={
                    modePermissions.canDirectChangeConveyor
                      ? 'Steady Continuous Flow: transports entity ahead of time so it arrives at CNC entrance right as CNC finishes'
                      : 'Requires Admin Approval in Live Production mode — click to propose switch to Steady Continuous Flow'
                  }
                >
                  Steady Continuous Flow
                </button>
                <button
                  onClick={() => handleSetConveyorMode('DEMAND_PULL')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                    simulationState.config.conveyorDispatchMode === 'DEMAND_PULL'
                      ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title={
                    modePermissions.canDirectChangeConveyor
                      ? 'Demand Pull (JIT): dispatched from inventory only after CNC finishes previous workpiece'
                      : 'Requires Admin Approval in Live Production mode — click to propose switch to Demand Pull (JIT)'
                  }
                >
                  Demand Pull (JIT)
                </button>
              </div>
            </div>

            {/* TIME & DATE STAMP BANNER - Real-Time Calendar, Clock, Shift Progress, and Backlog Arrears */}
            <section aria-label="Time and Date Stamp & Plant Operating Status">
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 shadow-xl flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            {/* Clock & Calendar Timestamp */}
            <div className="flex items-center gap-3.5">
              <div className="p-3 bg-gradient-to-tr from-cyan-600 to-indigo-600 text-white rounded-xl shadow-lg shadow-cyan-950/60">
                <Clock className="w-6 h-6 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                    Plant Real-Time Timestamp
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-800">
                    Day {simulationState.config.simulatedDayCount} • {shiftStartFormatted} Shift Start
                  </span>
                </div>
                <div className="flex items-baseline gap-3 mt-0.5">
                  <span className="text-2xl font-extrabold font-mono text-white tracking-tight">
                    {clockData.timeStr}
                  </span>
                  <span className="text-sm font-semibold text-slate-300">
                    {simulationState.config.simulatedDate}
                  </span>
                </div>
              </div>
            </div>

            {/* Shift Context & Cumulative Machine Wear */}
            <div className="flex-1 max-w-xl bg-slate-950/70 border border-slate-800/80 rounded-xl px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-200">
                    {shiftDuration}h Working Shift ({shiftStartFormatted} – {shiftEndFormatted})
                  </span>
                  {simulationState.config.lunchBreakEnabled &&
                  isShiftActive &&
                  currentHour >= lunchHourStart &&
                  currentHour < lunchHourEnd ? (
                    <span className="text-[10px] px-2 py-0.5 rounded font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/50 flex items-center gap-1 animate-pulse">
                      <span>☕ LUNCH BREAK ({lunchStartFormatted} – {lunchEndFormatted})</span>
                    </span>
                  ) : (
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-mono font-bold ${
                        simulationState.config.isShiftOpen
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                          : 'bg-amber-950 text-amber-300 border border-amber-800'
                      }`}
                    >
                      {simulationState.config.isShiftOpen ? 'ACTIVE SHIFT' : 'SHIFT CLOSED (MACHINES OFF)'}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  {simulationState.config.lunchBreakEnabled &&
                  isShiftActive &&
                  currentHour >= (simulationState.config.lunchBreakStartHour ?? 13.0) &&
                  currentHour < (simulationState.config.lunchBreakStartHour ?? 13.0) + (simulationState.config.lunchBreakDurationMinutes ?? 60) / 60
                    ? 'Workers on lunch break (60m) • Unloading & Manual Assembly paused • Factory on standby'
                    : simulationState.config.isShiftOpen
                    ? `Machines active • Flank wear rate ~0.045mm/h • Worker fatigue ${simulationState.config.workerFatiguePercentage}%`
                    : 'Shift closed • Transporters & CNC spindles powered down • Backlog rolls to arrears'}
                </p>
              </div>

              {/* Progress Bar */}
              <div className="text-right sm:min-w-[120px]">
                <span className="text-[10px] text-slate-400 font-mono block">
                  {shiftElapsedHours.toFixed(1)}h / {shiftDuration}h ({Math.min(100, Math.round((shiftElapsedHours / shiftDuration) * 100))}%)
                </span>
                <div className="w-full bg-slate-800 rounded-full h-2 mt-1 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-cyan-500 to-indigo-500 transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(0, (shiftElapsedHours / shiftDuration) * 100))}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Daily Target & Arrears Tracker */}
            {/* Failure Simulation Quick Controls & Advance Day */}
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <div className="bg-slate-950 border border-slate-800 px-3 py-2 rounded-xl text-xs space-y-0.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400 text-[10px] uppercase font-bold">Today Finished Goods:</span>
                  <span className="font-mono text-emerald-400 font-extrabold text-sm">
                    {simulationState.completedCount} / {simulationState.config.dailyTargetUnits}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 text-[10px] font-mono">
                  <span className="text-slate-400">Arrears Backlog:</span>
                  <span className={simulationState.config.arrearsUnits > 0 ? 'text-amber-400 font-bold' : 'text-slate-500'}>
                    {simulationState.config.arrearsUnits} units
                  </span>
                </div>
                <div className="text-[9px] text-cyan-300 font-mono">
                  360 RM Delivered (120/line)
                </div>
              </div>

              {/* Stochastic Failure Quick Action Controls */}
              <div className="flex items-center gap-1.5 bg-slate-950/80 border border-slate-800 p-1 rounded-xl">
                {/* Randomize Failure Button */}
                <button
                  onClick={handleRandomizeFailure}
                  className="px-2.5 py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-lg text-xs font-semibold flex items-center gap-1 transition"
                  title="Inject an immediate random machine failure event (bearing wear, spindle overheat, backlash, or tool chipping)"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden md:inline">Randomize Fault</span>
                </button>

                {/* Stochastic Autopilot Toggle */}
                <button
                  onClick={handleToggleRandomFailures}
                  className={`px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1 border transition ${
                    simulationState.config.randomFailuresEnabled
                      ? 'bg-purple-950/60 text-purple-300 border-purple-500/50 hover:bg-purple-900/60'
                      : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:bg-slate-700/80'
                  }`}
                  title={
                    simulationState.config.randomFailuresEnabled
                      ? `Stochastic failures active (MTBF: ${simulationState.config.mtbfHours}h, rate: ${simulationState.config.failureFrequency}). Click to pause.`
                      : 'Stochastic failures paused. Click to enable autonomous machine breakdowns.'
                  }
                >
                  <span className={`w-2 h-2 rounded-full ${simulationState.config.randomFailuresEnabled ? 'bg-purple-400 animate-ping' : 'bg-slate-500'}`} />
                  <span className="hidden sm:inline">Failures:</span>
                  <span className="font-mono font-bold">
                    {simulationState.config.randomFailuresEnabled ? `${simulationState.config.failureFrequency}` : 'OFF'}
                  </span>
                </button>

                {/* Repair All Machines Button */}
                {activeFaultCount > 0 && (
                  <button
                    onClick={handleRepairAll}
                    className="px-2.5 py-2 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/50 rounded-lg text-xs font-semibold flex items-center gap-1 transition animate-pulse"
                    title="Clear all active equipment faults and return machines to nominal processing"
                  >
                    <Wrench className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Repair All</span>
                  </button>
                )}
              </div>

              {/* Advance to Next Day Button (Admin Only) */}
              {canControlSimulationTime && (
                <button
                  onClick={handleRequestAdvanceDay}
                  className="px-3.5 py-2.5 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-cyan-950/50 transition hover:scale-[1.02] active:scale-[0.98]"
                  title={`Roll unfinished units into tomorrow's arrears, resume backlog pieces from their exact positions, reset shift clock to ${shiftStartFormatted}, and dispatch next truck delivery`}
                >
                  <RotateCcw className="w-3.5 h-3.5 text-cyan-200" />
                  <span className="whitespace-nowrap">Advance to Next Day</span>
                </button>
              )}
            </div>
          </div>

          {/* Failure Notification Toast */}
          {failureNotification && (
            <div className="mt-2.5 px-4 py-2 bg-gradient-to-r from-amber-950/90 via-slate-900 to-slate-900 border border-amber-500/50 rounded-xl text-xs text-amber-200 flex items-center justify-between shadow-xl animate-in fade-in slide-in-from-top-1">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="font-medium">{failureNotification}</span>
              </div>
              <button
                onClick={() => setFailureNotification(null)}
                className="text-slate-400 hover:text-white ml-2 text-xs font-bold px-1.5 py-0.5 rounded hover:bg-slate-800"
              >
                ✕
              </button>
            </div>
          )}
        </section>

        {/* Real-Time Animated Factory Floor Canvas */}
        <section aria-label="Factory Floor Layout & Animation">
          <FactoryCanvas
            simulationState={simulationState}
            selectedStationId={selectedStationId}
            onSelectStation={id => setSelectedStationId(id)}
            onTogglePlay={handleTogglePlay}
            onSpeedChange={handleSpeedChange}
            onStep={handleStep}
            onReset={handleReset}
            onOpenPlantConfigModal={() => setIsConfigModalOpen(true)}
            onSelectUnloadingMode={handleSelectUnloadingMode}
            isAdmin={isAdmin}
            onStopBlocked={() =>
              setSweepToast(
                'Action Blocked: Only authorized System Administrators (Sayandip Mallick, Nilesh Banik, Soumyajit Chakraborty, Chitrayan Biswas) can stop the digital twin simulation.'
              )
            }
          />
        </section>

        {/* Secondary Navigation Tabs */}
        <div className="flex border-b border-slate-800 bg-slate-900/60 rounded-xl p-1 gap-1 overflow-x-auto">
          <button
            onClick={() => setActiveMainTab('optimization')}
            className={`flex-1 py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap transition ${
              activeMainTab === 'optimization'
                ? 'bg-slate-800 text-cyan-300 shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Gauge className="w-4 h-4" />
            Operational Optimization & OEE
          </button>

          <button
            onClick={() => setActiveMainTab('performance_trends')}
            className={`flex-1 py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap transition ${
              activeMainTab === 'performance_trends'
                ? 'bg-slate-800 text-cyan-300 shadow border border-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <TrendingUp className="w-4 h-4 text-cyan-400" />
            Performance Trends (7 Days)
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-700/60 font-mono">
              Recharts
            </span>
          </button>

          <button
            onClick={() => setActiveMainTab('component_deep_dive')}
            className={`flex-1 py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap transition ${
              activeMainTab === 'component_deep_dive'
                ? 'bg-slate-800 text-cyan-300 shadow border border-cyan-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sliders className="w-4 h-4 text-cyan-400" />
            Component Deep-Dive & Analytics
          </button>

          <button
            onClick={() => setActiveMainTab('leaderboard')}
            className={`flex-1 py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap transition ${
              activeMainTab === 'leaderboard'
                ? 'bg-slate-800 text-cyan-300 shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-4 h-4" />
            Equipment Health & ML Matrix
          </button>

          <button
            onClick={() => setActiveMainTab('qc_subsystem')}
            className={`flex-1 py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-2 whitespace-nowrap transition ${
              activeMainTab === 'qc_subsystem'
                ? 'bg-slate-800 text-emerald-300 shadow border border-emerald-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            QC Subsystem & Rework Circuit
          </button>
        </div>

        {/* TAB 1: Optimization Dashboard */}
        {activeMainTab === 'optimization' && (
          <OptimizationDashboard
            oee={simulationState.oee}
            stations={simulationState.stations}
            completedCount={simulationState.completedCount}
            rejectedCount={simulationState.rejectedCount}
            wipCount={simulationState.wipCount}
            timeSeconds={simulationState.timeSeconds}
            bottleneckStationId={simulationState.bottleneckStationId}
            lineBalanceScore={simulationState.lineBalanceScore}
            onSelectStation={id => setSelectedStationId(id)}
            onAutoBalance={handleAutoBalance}
            performanceHistory={simulationState.performanceHistory}
            dailyTargetUnits={simulationState.config.dailyTargetUnits}
            currentArrearsUnits={simulationState.config.arrearsUnits}
            currentDayCount={simulationState.config.simulatedDayCount}
            simulatedDate={simulationState.config.simulatedDate}
            onAdvanceDay={handleRequestAdvanceDay}
          />
        )}

        {/* TAB: Dedicated Performance Trends (7 Days) */}
        {activeMainTab === 'performance_trends' && (
          <div className="space-y-4">
            <PerformanceTrendsCard
              performanceHistory={simulationState.performanceHistory}
              currentCompletedCount={simulationState.completedCount}
              dailyTargetUnits={simulationState.config.dailyTargetUnits}
              currentArrearsUnits={simulationState.config.arrearsUnits}
              currentDayCount={simulationState.config.simulatedDayCount}
              simulatedDate={simulationState.config.simulatedDate}
              onAdvanceDay={handleRequestAdvanceDay}
            />

            {/* 7-Day Performance Log & Variance Ledger */}
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-cyan-400" />
                    7-Day Simulation Output & Arrears Backlog Ledger
                  </h3>
                  <p className="text-xs text-slate-400">
                    Comprehensive daily shift reconciliation showing finished assemblies, target adherence, and arrears backlog carryover.
                  </p>
                </div>
                {canControlSimulationTime && (
                  <button
                    onClick={handleRequestAdvanceDay}
                    className="px-3 py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 text-indigo-200 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 shadow"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Advance Shift to Day {simulationState.config.simulatedDayCount + 1}</span>
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 font-semibold text-[11px]">
                      <th className="py-2.5 px-3">Simulation Day</th>
                      <th className="py-2.5 px-3">Simulated Date</th>
                      <th className="py-2.5 px-3">Finished Goods</th>
                      <th className="py-2.5 px-3">Daily Target</th>
                      <th className="py-2.5 px-3">Variance</th>
                      <th className="py-2.5 px-3">Arrears Backlog</th>
                      <th className="py-2.5 px-3">First Pass Yield</th>
                      <th className="py-2.5 px-3">OEE</th>
                      <th className="py-2.5 px-3">Shift Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {(simulationState.performanceHistory?.slice(-7) || []).map((row, idx) => {
                      const delta = row.finishedGoods - row.targetUnits;
                      const isMet = delta >= 0;

                      return (
                        <tr
                          key={`${row.dateStr}-${row.day}-${idx}`}
                          className={`hover:bg-slate-800/40 transition ${
                            row.isCurrentDay ? 'bg-cyan-950/20 font-bold' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3 text-white flex items-center gap-2 font-sans font-semibold">
                            {row.isCurrentDay && (
                              <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
                            )}
                            {row.dayLabel}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">{row.dateStr}</td>
                          <td className="py-2.5 px-3 text-cyan-300 font-bold">
                            {row.finishedGoods} units
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">
                            {row.targetUnits} units
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] ${
                                isMet
                                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                                  : 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
                              }`}
                            >
                              {isMet ? `+${delta}` : delta} u
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`font-semibold ${
                                row.arrearsBacklog > 20
                                  ? 'text-rose-400'
                                  : row.arrearsBacklog > 0
                                  ? 'text-amber-300'
                                  : 'text-emerald-400'
                              }`}
                            >
                              {row.arrearsBacklog} units
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-300">{row.fpy}%</td>
                          <td className="py-2.5 px-3 text-slate-300">{row.oee}%</td>
                          <td className="py-2.5 px-3 font-sans">
                            {row.isCurrentDay ? (
                              <span className="text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 px-2 py-0.5 rounded-full font-bold">
                                In Progress
                              </span>
                            ) : isMet ? (
                              <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-full font-semibold">
                                Quota Fulfilled
                              </span>
                            ) : (
                              <span className="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded-full font-semibold">
                                Deficit Rolled Over
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: In-Depth Component Analysis & Telemetry */}
        {activeMainTab === 'component_deep_dive' && (
          <ComponentDeepDiveView
            simulationState={simulationState}
            onSelectStation={id => setSelectedStationId(id)}
            onInjectFault={handleInjectFault}
            onPerformMaintenance={handleRepair}
            onOpenQCModal={id => {
              setSelectedQCId(id);
              setIsQCModalOpen(true);
            }}
          />
        )}

        {/* TAB 2: Equipment Health & ML Anomaly Matrix */}
        {activeMainTab === 'leaderboard' && (
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-cyan-400" />
                  Machine Learning Equipment Diagnostics & Anomaly Scores
                </h2>
                <p className="text-xs text-slate-400">
                  Continuous inference using Isolation Forest, Deep Autoencoders, and Weibull Remaining Useful Life (RUL) with active flank wear tracking
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const degradedCount = Object.values(simulationState.stations).filter(
                      s => s.mlResult.isAnomaly || s.sensors.toolWearIndex > 0.12 || s.sensors.vibrationRms > 2.8
                    ).length;
                    const faultCount = Object.values(simulationState.stations).filter(
                      s => s.activeFault !== 'NONE'
                    ).length;
                    setSweepToast(
                      `ML Sweep executed: 28 equipment units analyzed. Detected ${faultCount} critical fault(s) and ${degradedCount} component(s) in progressive wear/degradation zone.`
                    );
                    setTimeout(() => setSweepToast(null), 5000);
                  }}
                  className="px-3 py-1.5 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow"
                >
                  <Sparkles className="w-3.5 h-3.5 text-cyan-200" />
                  <span>Run ML Diagnostic Sweep</span>
                </button>
              </div>
            </div>

            {sweepToast && (
              <div className="p-3 bg-cyan-950/80 border border-cyan-500/50 rounded-xl text-xs text-cyan-200 flex items-center justify-between shadow-lg">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-cyan-400 flex-shrink-0" />
                  <span>{sweepToast}</span>
                </div>
                <button
                  onClick={() => setSweepToast(null)}
                  className="text-cyan-400 hover:text-white font-mono ml-3"
                >
                  ✕
                </button>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 font-semibold text-[11px]">
                    <th className="py-2.5 px-3">Equipment / Block</th>
                    <th className="py-2.5 px-3">SimEvents Tag</th>
                    <th className="py-2.5 px-3">Line</th>
                    <th className="py-2.5 px-3">Vibration (ISO 10816)</th>
                    <th className="py-2.5 px-3">Temp (°C)</th>
                    <th className="py-2.5 px-3">Tool Wear (VB)</th>
                    <th className="py-2.5 px-3">Anomaly Index</th>
                    <th className="py-2.5 px-3">ML Diagnostic Class</th>
                    <th className="py-2.5 px-3">RUL (Hours)</th>
                    <th className="py-2.5 px-3 text-right">Quick Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {Object.values(simulationState.stations)
                    .filter(s => !s.isQueue && s.type !== 'truck_source' && s.type !== 'sink_dispatch')
                    .map(station => {
                      const ml = station.mlResult;
                      const hasFault = station.activeFault !== 'NONE';
                      const isDegraded = ml.isAnomaly || station.sensors.toolWearIndex > 0.14 || station.sensors.vibrationRms > 2.8;

                      return (
                        <tr
                          key={station.id}
                          onClick={() => setSelectedStationId(station.id)}
                          className="hover:bg-slate-800/40 cursor-pointer transition"
                        >
                          <td className="py-2.5 px-3 font-semibold text-white flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${
                              hasFault
                                ? 'bg-rose-500 animate-pulse'
                                : isDegraded
                                ? 'bg-amber-400'
                                : 'bg-emerald-400'
                            }`} />
                            <div>
                              <div className="text-white font-medium">{station.name}</div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                Run Hours: {station.cumulativeRunHours.toFixed(1)}h
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-cyan-400 text-[11px]">
                            {station.simulinkTag}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400 font-mono">
                            {station.line}
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            <span className={`${
                              station.sensors.vibrationRms > 4.5
                                ? 'text-rose-400 font-bold'
                                : station.sensors.vibrationRms > 2.8
                                ? 'text-amber-400 font-bold'
                                : 'text-slate-300'
                            }`}>
                              {station.sensors.vibrationRms.toFixed(2)} mm/s
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            <span className={`${
                              station.sensors.temperature > 65
                                ? 'text-rose-400 font-bold'
                                : station.sensors.temperature > 52
                                ? 'text-amber-400 font-bold'
                                : 'text-slate-300'
                            }`}>
                              {station.sensors.temperature.toFixed(1)} °C
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono">
                            {station.sensors.toolWearIndex > 0 ? (
                              <span className={station.sensors.toolWearIndex > 0.25 ? 'text-rose-400 font-bold' : station.sensors.toolWearIndex > 0.14 ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                                {station.sensors.toolWearIndex.toFixed(3)} mm
                              </span>
                            ) : (
                              <span className="text-slate-500">N/A</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-16 bg-slate-800 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    ml.anomalyScore > 0.5
                                      ? 'bg-rose-500'
                                      : ml.anomalyScore > 0.25
                                      ? 'bg-amber-400'
                                      : 'bg-cyan-500'
                                  }`}
                                  style={{ width: `${Math.min(100, ml.anomalyScore * 100)}%` }}
                                />
                              </div>
                              <span className="font-mono text-[11px] font-bold">
                                {(ml.anomalyScore * 100).toFixed(0)}%
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold inline-block ${
                              hasFault
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : isDegraded
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                            }`}>
                              {ml.predictedFailureClass}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold">
                            <span className={
                              ml.remainingUsefulLifeHours < 24
                                ? 'text-rose-400'
                                : ml.remainingUsefulLifeHours < 80
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                            }>
                              {ml.remainingUsefulLifeHours} hrs
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {hasFault ? (
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    handleRepair(station.id);
                                  }}
                                  className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] rounded font-semibold transition shadow"
                                  title="Perform maintenance and repair this machine"
                                >
                                  Repair
                                </button>
                              ) : (
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    const fault: FaultType = station.type === 'cnc_lathe'
                                      ? 'TOOL_FLANK_WEAR'
                                      : station.type === 'cnc_milling'
                                      ? 'SPINDLE_THERMAL_EXPANSION'
                                      : 'SPINDLE_BEARING_VIBRATION';
                                    handleInjectFault(station.id, fault);
                                  }}
                                  className="px-2 py-1 bg-rose-950/60 hover:bg-rose-900/80 text-rose-300 border border-rose-700/50 text-[10px] rounded font-semibold transition"
                                  title="Inject test failure into this machine"
                                >
                                  Inject Fault
                                </button>
                              )}
                              <button
                                onClick={e => {
                                  e.stopPropagation();
                                  setSelectedStationId(station.id);
                                }}
                                className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] rounded font-semibold transition"
                              >
                                Inspect
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: QC Subsystem & Rework Circuit */}
        {activeMainTab === 'qc_subsystem' && (
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  Quality Control Subsystem (Check I, Check II, Rework, Check III)
                </h2>
                <p className="text-xs text-slate-400">
                  Exact block wiring and routing matching your uploaded Quality Control subsystem diagram.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsQCModalOpen(true)}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow"
                >
                  <span>Open Fullscreen Subsystem Studio</span>
                  <span>↗</span>
                </button>
              </div>
            </div>

            {/* Side-by-side screenshot & live metrics */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Original Screenshot Reference */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
                <div className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                  <span>Simulink Subsystem Screenshot:</span>
                  <span className="text-[10px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded font-mono">
                    public/assets/aistudio/Screenshot_2026-11-03_2032002_16658021.png
                  </span>
                </div>
                <div className="bg-white/95 p-2 rounded-lg flex justify-center overflow-hidden border border-slate-700">
                  <img
                    src="/assets/aistudio/Screenshot_2026-11-03_2032002_16658021.png"
                    alt="Simulink Quality Control Subsystem Diagram"
                    className="max-h-48 object-contain rounded"
                  />
                </div>
                <div className="text-[11px] text-slate-400 leading-relaxed">
                  Notice the 3-stage flow: <strong>CHECK I</strong> passes directly to top outfeed or diverts to <strong>CHECK II</strong>. CHECK II splits fatal rejects to <strong>Scrap Sink 1</strong> or routes recoverable parts to <strong>REWORK</strong> $\rightarrow$ <strong>CHECK III</strong> $\rightarrow$ Output Join!
                </div>
              </div>

              {/* Live Yield & Flow State */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-3 flex flex-col justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-300 mb-2">
                    Live Performance across 3 Intake Lines:
                  </div>

                  <div className="space-y-2.5">
                    {[
                      { id: 'qc_rm1', label: 'QC Line 1 (Lathe Shafts)' },
                      { id: 'qc_rm2', label: 'QC Line 2 (Milled Housings)' },
                      { id: 'qc_rm3', label: 'QC Line 3 (Shaped Gears)' },
                    ].map(line => {
                      const st = simulationState.stations[line.id];
                      const qc = st?.qcSubsystem;
                      return (
                        <div key={line.id} className="p-2.5 bg-slate-900 rounded-lg border border-slate-800 text-xs">
                          <div className="flex justify-between items-center mb-1">
                            <span className="font-semibold text-white">{line.label}</span>
                            <span className="font-mono text-cyan-400 font-bold">
                              FPY: {qc?.firstPassYield ?? 88}% • RTY: {qc?.rolledThroughputYield ?? 94}%
                            </span>
                          </div>
                          <div className="flex justify-between text-[11px] text-slate-400">
                            <span>Check I Passed: <strong className="text-emerald-400">{qc?.check1Passed ?? 14}</strong></span>
                            <span>Reworked: <strong className="text-amber-400">{qc?.reworkProcessed ?? 2}</strong></span>
                            <span>Scrapped: <strong className="text-rose-400">{(qc?.check2Scrapped ?? 0) + (qc?.check3Scrapped ?? 0)}</strong></span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-800 flex justify-between items-center text-[11px] text-slate-400">
                  <span>Six Sigma DMAIC Integration</span>
                  <button
                    onClick={() => setIsQCModalOpen(true)}
                    className="text-cyan-400 hover:text-cyan-300 font-semibold underline"
                  >
                    Launch Interactive Schematic →
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        </div>
        )}
      </main>

      {/* Floating Action Button for AI Co-Pilot */}
      <button
        onClick={() => setIsAIChatbotOpen(true)}
        className="fixed bottom-5 right-5 z-40 px-4 py-3 bg-gradient-to-r from-purple-600 via-indigo-600 to-cyan-600 hover:from-purple-500 hover:to-cyan-500 text-white font-bold rounded-2xl shadow-2xl shadow-purple-950/80 flex items-center gap-2.5 transition transform hover:scale-105 active:scale-95 border border-purple-400/40"
      >
        <div className="relative">
          <Bot className="w-5 h-5 text-white" />
          <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
        </div>
        <span className="text-xs tracking-wide">AI Plant Co-Pilot</span>
      </button>

      {/* Slide-out Station Telemetry Drawer */}
      <StationTelemetryDrawer
        station={selectedStation}
        entities={simulationState.entities}
        onClose={() => setSelectedStationId(null)}
        onInjectFault={handleInjectFault}
        onRepair={handleRepair}
        onToggleManualStop={handleToggleManualStop}
        onOpenQCSubsystem={id => {
          setSelectedQCId(id);
          setIsQCModalOpen(true);
        }}
        onOpenEntityInspection={id => {
          setInspectionStationId(id as InspectableStationId);
        }}
      />

      {/* Entity Inspection Modal for Inventory, Converge, and Dispatch blocks */}
      {!!inspectionStationId && (
        <EntityInspectionModal
          isOpen={true}
          stationId={inspectionStationId}
          onClose={() => setInspectionStationId(null)}
          onSelectStation={id => setInspectionStationId(id)}
          state={simulationState}
        />
      )}

      {/* Employee & Workforce Setup Modal */}
      <EmployeeManagementModal
        isOpen={isEmployeeModalOpen}
        onClose={() => setIsEmployeeModalOpen(false)}
        employees={employees}
        onUpdateEmployees={handleUpdateEmployees}
        isAdmin={isAdmin}
        adminEmail={authSession.operator?.email}
        adminBadge={authSession.operator?.badgeId}
        shiftStartHour={shiftStart}
        shiftDurationHours={shiftDuration}
      />

      {/* AI Plant Diagnostics Chatbot Modal */}
      <PlantAIChatbotModal
        isOpen={isAIChatbotOpen}
        onClose={() => setIsAIChatbotOpen(false)}
        simulationState={simulationState}
        onRepairStation={handleRepair}
      />

      {/* Quality Control Subsystem Modal */}
      <QCSubsystemModal
        isOpen={isQCModalOpen}
        onClose={() => setIsQCModalOpen(false)}
        stations={simulationState.stations}
        selectedQCId={selectedQCId}
        onSelectQCId={id => setSelectedQCId(id)}
      />

      {/* Material Traceability & Excel CSV Export Modal */}
      <MaterialTraceabilityModal
        isOpen={isTraceabilityModalOpen}
        onClose={() => setIsTraceabilityModalOpen(false)}
        records={simulationState.itemLifecycleLedger || []}
        currentDateStr={simulationState.config.simulatedDate}
      />

      {/* Data Integration & ML Engineering Modal */}
      <DataIntegrationGuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
        onInjectExternalTelemetry={handleInjectExternalTelemetry}
      />

      {/* Plant Operational Configuration Modal */}
      <PlantConfigModal
        isOpen={isConfigModalOpen}
        onClose={() => setIsConfigModalOpen(false)}
        config={simulationState.config}
        onSaveConfig={handleSaveConfig}
        onTriggerRandomFailure={handleRandomizeFailure}
        onRepairAll={handleRepairAll}
        isAdmin={isAdmin}
        environment={authSession.environment}
        onRequestApproval={handleParameterApprovalRequest}
      />

      {/* In-App Change Password Modal (with Show/Hide Password Toggles) */}
      {isChangePasswordOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl p-6 text-slate-100 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-cyan-950 border border-cyan-700 text-cyan-400">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Change Account Password</h3>
                  <p className="text-[11px] text-slate-400">
                    {authSession.operator.email} ({authSession.operator.badgeId})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsChangePasswordOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                ✕
              </button>
            </div>

            {changePwdStatus && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                  changePwdStatus.type === 'ok'
                    ? 'bg-emerald-950/70 border-emerald-600 text-emerald-200'
                    : 'bg-rose-950/70 border-rose-600 text-rose-200'
                }`}
              >
                {changePwdStatus.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                )}
                <span>{changePwdStatus.text}</span>
              </div>
            )}

            <form onSubmit={handleChangePasswordSubmit} className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Current Password *</label>
                <div className="relative">
                  <input
                    type={showChangePwdFields.current ? 'text' : 'password'}
                    value={changePwdForm.currentPassword}
                    onChange={e => setChangePwdForm(f => ({ ...f, currentPassword: e.target.value }))}
                    placeholder="Enter current password"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 pr-9 text-xs text-white font-mono focus:outline-none focus:border-cyan-500"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowChangePwdFields(s => ({ ...s, current: !s.current }))}
                    aria-label={showChangePwdFields.current ? 'Hide current password' : 'Show current password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showChangePwdFields.current ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">New Password (min 6 chars) *</label>
                <div className="relative">
                  <input
                    type={showChangePwdFields.next ? 'text' : 'password'}
                    value={changePwdForm.newPassword}
                    onChange={e => setChangePwdForm(f => ({ ...f, newPassword: e.target.value }))}
                    placeholder="Enter new password"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 pr-9 text-xs text-white font-mono focus:outline-none focus:border-cyan-500"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowChangePwdFields(s => ({ ...s, next: !s.next }))}
                    aria-label={showChangePwdFields.next ? 'Hide new password' : 'Show new password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showChangePwdFields.next ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Confirm New Password *</label>
                <div className="relative">
                  <input
                    type={showChangePwdFields.confirm ? 'text' : 'password'}
                    value={changePwdForm.confirmNewPassword}
                    onChange={e => setChangePwdForm(f => ({ ...f, confirmNewPassword: e.target.value }))}
                    placeholder="Re-enter new password"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 pr-9 text-xs text-white font-mono focus:outline-none focus:border-cyan-500"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowChangePwdFields(s => ({ ...s, confirm: !s.confirm }))}
                    aria-label={showChangePwdFields.confirm ? 'Hide confirm new password' : 'Show confirm new password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    {showChangePwdFields.confirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsChangePasswordOpen(false)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isChangingPwd}
                  className="px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 disabled:opacity-50 text-white font-bold shadow"
                >
                  {isChangingPwd ? 'Updating...' : 'Save New Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Governance, Parameter Proposals & Audit Trail Modal */}
      {isApprovalsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-3xl max-h-[90vh] rounded-2xl shadow-2xl flex flex-col text-slate-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800 bg-slate-950/90 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-600 rounded-xl text-white">
                  <ShieldCheck className="w-5 h-5 text-amber-400" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    Admin Governance, Proposals & Audit Trail
                  </h3>
                  <p className="text-xs text-slate-400">
                    Active Profile: <strong className="text-slate-200">{authSession.operator.name}</strong> ({authSession.operator.badgeId}) •{' '}
                    {isAdmin ? <span className="text-emerald-400 font-bold">Authorized Admin</span> : <span className="text-amber-400">Operator Access</span>}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsApprovalsModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
              >
                ✕
              </button>
            </div>

            {/* Modal Sub-Tabs */}
            <div className="px-5 pt-3 bg-slate-950/50 border-b border-slate-800 flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setApprovalsModalTab('proposals')}
                className={`px-3.5 py-2 rounded-t-lg font-bold flex items-center gap-1.5 border-b-2 transition ${
                  approvalsModalTab === 'proposals'
                    ? 'border-cyan-400 text-cyan-300 bg-slate-900'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>Pending Proposals ({changeRequests.filter(r => r.status === 'PENDING_ADMIN_APPROVAL').length})</span>
              </button>
              <button
                type="button"
                onClick={() => setApprovalsModalTab('audit')}
                className={`px-3.5 py-2 rounded-t-lg font-bold flex items-center gap-1.5 border-b-2 transition ${
                  approvalsModalTab === 'audit'
                    ? 'border-cyan-400 text-cyan-300 bg-slate-900'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <History className="w-3.5 h-3.5 text-cyan-400" />
                <span>Audit Trail {isSayandip ? '(Delete Enabled)' : ''}</span>
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {approvalsModalTab === 'proposals' ? (
                <>
                  {/* 4 Designated Super-Admins Directory */}
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <div className="text-xs font-bold text-slate-300 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 text-cyan-400" />
                        4 Designated System Administrators
                      </span>
                      <span className="text-[10px] font-mono text-cyan-400">JWT Verified Governance</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {DESIGNATED_ADMINS.map(admin => (
                        <div key={admin.badgeId} className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-between">
                          <div className="min-w-0 pr-2">
                            <div className="font-bold text-white text-[11px] truncate">{admin.name}</div>
                            <div className="text-[10px] text-cyan-300 font-mono truncate">{admin.email}</div>
                            <div className="text-[9px] text-slate-400 font-mono truncate">{admin.badgeId}</div>
                          </div>
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-700 font-mono font-bold shrink-0">
                            ADMIN
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Pending Parameter & Layout Change Proposals List */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-300 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        Pending Proposals ({changeRequests.filter(r => r.status === 'PENDING_ADMIN_APPROVAL').length})
                      </span>
                      <button onClick={loadChangeRequests} className="text-cyan-400 hover:underline text-[11px]">
                        Refresh
                      </button>
                    </div>

                    {changeRequests.filter(r => r.status === 'PENDING_ADMIN_APPROVAL').length === 0 ? (
                      <div className="py-8 text-center border border-dashed border-slate-800 rounded-xl text-slate-400 text-xs">
                        <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-400 mb-2 opacity-80" />
                        <p className="font-semibold text-slate-200">No Pending Change Proposals</p>
                        <p className="text-slate-500 text-[11px] mt-0.5">
                          When operators propose changes to Shift & Logistics, Conveyor Mode, or Custom Layout in Production mode, they appear here.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {changeRequests
                          .filter(r => r.status === 'PENDING_ADMIN_APPROVAL')
                          .map(req => (
                            <div
                              key={req.id}
                              className="p-3.5 rounded-xl bg-slate-950 border border-amber-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                            >
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-white text-xs">{req.requesterName}</span>
                                  <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-cyan-300">
                                    {req.requesterBadge}
                                  </span>
                                  {req.category && (
                                    <span className="font-mono text-[9px] px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-700">
                                      {req.category}
                                    </span>
                                  )}
                                  <span className="text-[10px] text-slate-500 font-mono">
                                    {new Date(req.createdAt || req.timestamp || Date.now()).toLocaleTimeString()}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-300 font-mono">
                                  {req.category === 'CUSTOM_LAYOUT' || req.proposedLayout ? (
                                    <span>
                                      Layout Update:{' '}
                                      <strong className="text-cyan-300">
                                        {req.proposedLayout?.blocks?.length || 0} blocks, {req.proposedLayout?.connections?.length || 0} wires
                                      </strong>{' '}
                                      (entities preserved)
                                    </span>
                                  ) : (
                                    <span>
                                      Parameters:{' '}
                                      <strong className="text-cyan-300">
                                        {Object.keys(req.proposedChanges || req.proposedConfigChanges || {}).join(', ') || req.title}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                                {(req.reason || req.description) && (
                                  <div className="text-[10px] text-slate-400 italic">
                                    "{req.reason || req.description}"
                                  </div>
                                )}
                              </div>

                              {isAdmin ? (
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    onClick={() => handleReviewProposal(req.id, true)}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1 shadow transition"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Approve & Apply</span>
                                  </button>
                                  <button
                                    onClick={() => handleReviewProposal(req.id, false)}
                                    className="px-2.5 py-1.5 rounded-lg bg-rose-900/60 hover:bg-rose-800 text-rose-200 text-xs flex items-center gap-1 border border-rose-700 transition"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Reject</span>
                                  </button>
                                </div>
                              ) : (
                                <div className="text-[10px] text-amber-400 bg-amber-950/40 border border-amber-800 px-2.5 py-1 rounded-lg">
                                  Awaiting Super-Admin Approval
                                </div>
                              )}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <AuditTrailView
                  title="System Governance & Asset Audit Trail"
                  exportedBy={authSession.operator.email}
                  canDelete={isSayandip}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Daily Shift Summary Report Modal */}
      <ShiftSummaryModal
        isOpen={isShiftSummaryOpen}
        onClose={() => setIsShiftSummaryOpen(false)}
        report={{
          ...shiftSummaryReport,
          ...(liveSyncedReportMeta.shiftCompletedRemotely &&
          liveSyncedReportMeta.remoteDayNumber === shiftSummaryReport.dayNumber
            ? { shiftStatus: 'SHIFT_COMPLETED' as const }
            : {}),
        }}
        isLiveSynced={Boolean(liveSyncedReportMeta.syncedAt)}
        lastSyncedAt={liveSyncedReportMeta.syncedAt}
        onAdvanceToNextDay={() => {
          handleRequestAdvanceDay();
          setIsShiftSummaryOpen(false);
        }}
      />

      {/* Confirmation Modal Prompt for Starting, Pausing, Resetting, and Advancing to Next Day */}
      {confirmModal && confirmModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl p-6 text-slate-100 space-y-4">
            <div className="flex items-center gap-3">
              <div
                className={`p-2.5 rounded-xl text-white ${
                  confirmModal.isDestructive
                    ? 'bg-rose-600/20 text-rose-400 border border-rose-500/40'
                    : 'bg-cyan-600/20 text-cyan-400 border border-cyan-500/40'
                }`}
              >
                {confirmModal.action === 'RESET' ? (
                  <RotateCcw className="w-5 h-5 text-rose-400" />
                ) : confirmModal.action === 'ADVANCE_DAY' ? (
                  <Calendar className="w-5 h-5 text-indigo-400" />
                ) : confirmModal.action === 'START' ? (
                  <Play className="w-5 h-5 text-emerald-400" />
                ) : (
                  <Pause className="w-5 h-5 text-amber-400" />
                )}
              </div>
              <div>
                <h3 className="text-base font-bold text-white">{confirmModal.title}</h3>
                <span className="text-[10px] font-mono text-cyan-400 uppercase tracking-wider">
                  Uniform Simulation Clock Control
                </span>
              </div>
            </div>

            <div className="text-xs text-slate-300 leading-relaxed whitespace-pre-line bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              {confirmModal.description}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                disabled={isProcessingAction}
                onClick={() => setConfirmModal(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isProcessingAction}
                onClick={handleExecuteConfirmedAction}
                className={`px-4 py-2 rounded-xl text-xs font-bold text-white shadow-lg transition flex items-center gap-1.5 ${
                  confirmModal.isDestructive
                    ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-950/50'
                    : 'bg-cyan-600 hover:bg-cyan-500 shadow-cyan-950/50'
                }`}
              >
                {isProcessingAction ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Syncing Clock...</span>
                  </>
                ) : (
                  <span>{confirmModal.confirmLabel}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
