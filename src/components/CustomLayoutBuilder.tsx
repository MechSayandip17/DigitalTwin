import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Plus,
  Trash2,
  Sliders,
  Layers,
  ArrowRight,
  Cpu,
  Package,
  CheckCircle2,
  Truck,
  Wrench,
  Flame,
  Bot,
  GitBranch,
  GitMerge,
  ZoomIn,
  ZoomOut,
  Grid,
  Copy,
  Undo2,
  Redo2,
  LayoutGrid,
  Search,
  ShieldAlert,
  Send,
  Link2,
  Sparkles,
} from 'lucide-react';
import {
  CustomBlock,
  CustomBlockCategory,
  CustomConnection,
  CustomLayoutState,
  CustomPort,
} from '../types/customLayout';
import { PlantSimulationState } from '../types/factory';
import { TwinEnvironment } from '../types/auth';
import {
  createDefaultCustomLayout,
  tickCustomLayoutSimulation,
} from '../simulation/customSimEngine';
import { DEFAULT_PLANT_CONNECTIONS } from '../simulation/plantEngine';

interface BlockTemplate {
  key: string;
  category: CustomBlockCategory;
  name: string;
  subType: string;
  description: string;
  cycleTimeSeconds: number;
  queueCapacity: number;
  powerKw: number;
  costPerHour: number;
  inputs: CustomPort[];
  outputs: CustomPort[];
  width?: number;
  height?: number;
}

const BLOCK_LIBRARY: BlockTemplate[] = [
  // 1. Sources
  {
    key: 'source-dock',
    category: 'SOURCE',
    name: 'Raw Material Dock',
    subType: 'truck_source',
    description: 'Primary RM truck & dock arrival source',
    cycleTimeSeconds: 3.5,
    queueCapacity: 120,
    powerKw: 10,
    costPerHour: 25,
    inputs: [],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'source-feeder',
    category: 'SOURCE',
    name: 'Automated Batch Feeder',
    subType: 'batch_feeder',
    description: 'High-speed vibratory bowl / pallet feeder',
    cycleTimeSeconds: 2.2,
    queueCapacity: 80,
    powerKw: 6,
    costPerHour: 18,
    inputs: [],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Feed' }],
  },
  // 2. Machining & Processing
  {
    key: 'proc-lathe',
    category: 'PROCESSING',
    name: 'CNC Turning Lathe',
    subType: 'cnc_lathe',
    description: 'Precision shaft turning (6.0m nominal)',
    cycleTimeSeconds: 6.0,
    queueCapacity: 20,
    powerKw: 38,
    costPerHour: 62,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'proc-mill',
    category: 'PROCESSING',
    name: 'CNC 5-Axis Milling',
    subType: 'cnc_milling',
    description: 'Multi-axis aerospace housing milling',
    cycleTimeSeconds: 4.0,
    queueCapacity: 20,
    powerKw: 45,
    costPerHour: 72,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'proc-shaping',
    category: 'PROCESSING',
    name: 'CNC Gear Shaping',
    subType: 'cnc_shaping',
    description: 'Spline & involute gear tooth shaping',
    cycleTimeSeconds: 3.5,
    queueCapacity: 20,
    powerKw: 32,
    costPerHour: 58,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'proc-grinder',
    category: 'PROCESSING',
    name: 'Precision Surface Grinder',
    subType: 'surface_grinder',
    description: 'Sub-micron Ra finish grinding cell',
    cycleTimeSeconds: 4.5,
    queueCapacity: 15,
    powerKw: 26,
    costPerHour: 52,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'proc-laser',
    category: 'PROCESSING',
    name: 'Fiber Laser Cutter',
    subType: 'laser_cutter',
    description: 'High-wattage sheet & blank profiling',
    cycleTimeSeconds: 2.8,
    queueCapacity: 25,
    powerKw: 42,
    costPerHour: 68,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  // 3. Thermal & Surface Treatment
  {
    key: 'treat-furnace',
    category: 'TREATMENT',
    name: 'Heat Treatment Furnace',
    subType: 'heat_treatment',
    description: 'Case hardening & annealing kiln (HRC 48)',
    cycleTimeSeconds: 7.5,
    queueCapacity: 30,
    powerKw: 65,
    costPerHour: 85,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Charge' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Quench Out' }],
  },
  {
    key: 'treat-wash',
    category: 'TREATMENT',
    name: 'Ultrasonic Wash & Deburr',
    subType: 'wash_deburr',
    description: 'Coolant degreasing & precision edge deburr',
    cycleTimeSeconds: 2.0,
    queueCapacity: 30,
    powerKw: 14,
    costPerHour: 28,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Clean Out' }],
  },
  // 4. Robotics & Automation
  {
    key: 'robot-arm',
    category: 'ROBOTICS',
    name: '6-Axis Robotic Arm',
    subType: 'robot_pick_place',
    description: 'Autonomous machine tending & pallet load',
    cycleTimeSeconds: 1.8,
    queueCapacity: 12,
    powerKw: 9,
    costPerHour: 34,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Pick' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Place' }],
  },
  {
    key: 'robot-weld',
    category: 'ROBOTICS',
    name: 'Robotic TIG Welding Cell',
    subType: 'robot_welder',
    description: 'Closed-loop seam welding enclosure',
    cycleTimeSeconds: 4.2,
    queueCapacity: 15,
    powerKw: 29,
    costPerHour: 56,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Jig In' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Weld Out' }],
  },
  // 5. Transport & Conveyors
  {
    key: 'trans-belt',
    category: 'TRANSPORT',
    name: 'Flat Belt Conveyor',
    subType: 'transporter',
    description: 'Tension-monitored motorized belt line',
    cycleTimeSeconds: 2.5,
    queueCapacity: 15,
    powerKw: 7.5,
    costPerHour: 15,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'trans-agv',
    category: 'TRANSPORT',
    name: 'Autonomous AGV Shuttle',
    subType: 'agv_shuttle',
    description: 'LiDAR-guided flexible floor transport',
    cycleTimeSeconds: 3.0,
    queueCapacity: 10,
    powerKw: 5.0,
    costPerHour: 22,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Load' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Unload' }],
  },
  // 6. Queues & Routing
  {
    key: 'queue-fifo',
    category: 'QUEUE',
    name: 'FIFO Staging Buffer',
    subType: 'buffer_fifo',
    description: 'Decouples upstream/downstream bottlenecks',
    cycleTimeSeconds: 0.5,
    queueCapacity: 50,
    powerKw: 2.0,
    costPerHour: 6,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }],
  },
  {
    key: 'route-diverter',
    category: 'ROUTING',
    name: '2-Way Flow Diverter',
    subType: 'flow_splitter',
    description: 'Splits workpieces across 2 parallel lines',
    cycleTimeSeconds: 0.5,
    queueCapacity: 20,
    powerKw: 3.0,
    costPerHour: 10,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'In' }],
    outputs: [
      { id: 'out-1', type: 'OUTPUT', label: 'Branch A' },
      { id: 'out-2', type: 'OUTPUT', label: 'Branch B' },
    ],
    height: 100,
  },
  {
    key: 'route-merge',
    category: 'ROUTING',
    name: '3-Way Flow Merge',
    subType: 'converge_join',
    description: 'Synchronizes 3 streams into single line',
    cycleTimeSeconds: 0.6,
    queueCapacity: 30,
    powerKw: 3.5,
    costPerHour: 12,
    inputs: [
      { id: 'in-1', type: 'INPUT', label: 'Line 1' },
      { id: 'in-2', type: 'INPUT', label: 'Line 2' },
      { id: 'in-3', type: 'INPUT', label: 'Line 3' },
    ],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Merged' }],
    height: 112,
  },
  // 7. Quality & Metrology
  {
    key: 'qc-3stage',
    category: 'QUALITY',
    name: '3-Stage QC & Rework',
    subType: 'quality_control',
    description: 'Check I-III inspection with reject port',
    cycleTimeSeconds: 3.5,
    queueCapacity: 20,
    powerKw: 12,
    costPerHour: 38,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Inspect' }],
    outputs: [
      { id: 'out-1', type: 'OUTPUT', label: 'Pass' },
      { id: 'out-2', type: 'OUTPUT', label: 'Rework/Scrap' },
    ],
    height: 100,
  },
  {
    key: 'qc-cmm',
    category: 'QUALITY',
    name: 'Laser CMM Vision Scanner',
    subType: 'vision_cmm',
    description: 'Optical 3D dimensional tolerance check',
    cycleTimeSeconds: 2.4,
    queueCapacity: 15,
    powerKw: 9,
    costPerHour: 44,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Scan In' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Verified' }],
  },
  // 8. Assembly & Sinks
  {
    key: 'asm-final',
    category: 'ASSEMBLY',
    name: 'Final Assembly Cell',
    subType: 'final_assembly',
    description: 'Combines machined sub-components (4.0m)',
    cycleTimeSeconds: 4.0,
    queueCapacity: 20,
    powerKw: 18,
    costPerHour: 48,
    inputs: [
      { id: 'in-1', type: 'INPUT', label: 'Sub-A' },
      { id: 'in-2', type: 'INPUT', label: 'Sub-B' },
    ],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Assembled' }],
    height: 100,
  },
  {
    key: 'asm-pack',
    category: 'ASSEMBLY',
    name: 'Automated Palletizer',
    subType: 'packaging',
    description: 'Protective crating, barcode & palletizing',
    cycleTimeSeconds: 3.0,
    queueCapacity: 25,
    powerKw: 15,
    costPerHour: 32,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }],
    outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Crated' }],
  },
  {
    key: 'sink-dispatch',
    category: 'SINK',
    name: 'Warehouse Dispatch Sink',
    subType: 'sink_dispatch',
    description: 'Finished goods inventory & dispatch dock',
    cycleTimeSeconds: 1.0,
    queueCapacity: 500,
    powerKw: 8,
    costPerHour: 18,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Arrival' }],
    outputs: [],
  },
  {
    key: 'sink-scrap',
    category: 'SINK',
    name: 'Scrap / Quarantine Sink',
    subType: 'scrap_sink',
    description: 'Collects non-conforming rejected parts',
    cycleTimeSeconds: 0.5,
    queueCapacity: 200,
    powerKw: 2,
    costPerHour: 5,
    inputs: [{ id: 'in-1', type: 'INPUT', label: 'Reject In' }],
    outputs: [],
  },
];

const CATEGORY_LABELS: Record<CustomBlockCategory, string> = {
  SOURCE: '1. Material Inflow',
  PROCESSING: '2. CNC & Machining',
  TREATMENT: '3. Thermal & Surface',
  ROBOTICS: '4. Robotics & Welding',
  TRANSPORT: '5. Transport & AGVs',
  QUEUE: '6. Buffers & Queues',
  ROUTING: '7. Flow Routing',
  QUALITY: '8. Metrology & QC',
  ASSEMBLY: '9. Assembly & Packing',
  SINK: '10. Dispatch & Sinks',
};

const CATEGORY_STYLES: Record<
  CustomBlockCategory,
  { bg: string; border: string; text: string; accentHex: string; icon: React.ReactNode }
> = {
  SOURCE: {
    bg: 'bg-blue-950/85',
    border: 'border-blue-500/60',
    text: 'text-blue-300',
    accentHex: '#3b82f6',
    icon: <Truck className="w-3.5 h-3.5 text-blue-400 shrink-0" />,
  },
  PROCESSING: {
    bg: 'bg-indigo-950/85',
    border: 'border-indigo-500/60',
    text: 'text-indigo-300',
    accentHex: '#6366f1',
    icon: <Cpu className="w-3.5 h-3.5 text-indigo-400 shrink-0" />,
  },
  TREATMENT: {
    bg: 'bg-orange-950/85',
    border: 'border-orange-500/60',
    text: 'text-orange-300',
    accentHex: '#f97316',
    icon: <Flame className="w-3.5 h-3.5 text-orange-400 shrink-0" />,
  },
  ROBOTICS: {
    bg: 'bg-fuchsia-950/85',
    border: 'border-fuchsia-500/60',
    text: 'text-fuchsia-300',
    accentHex: '#d946ef',
    icon: <Bot className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />,
  },
  TRANSPORT: {
    bg: 'bg-cyan-950/85',
    border: 'border-cyan-500/60',
    text: 'text-cyan-300',
    accentHex: '#06b6d4',
    icon: <ArrowRight className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
  },
  QUEUE: {
    bg: 'bg-amber-950/85',
    border: 'border-amber-500/60',
    text: 'text-amber-300',
    accentHex: '#f59e0b',
    icon: <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
  },
  ROUTING: {
    bg: 'bg-teal-950/85',
    border: 'border-teal-500/60',
    text: 'text-teal-300',
    accentHex: '#14b8a6',
    icon: <GitBranch className="w-3.5 h-3.5 text-teal-400 shrink-0" />,
  },
  QUALITY: {
    bg: 'bg-emerald-950/85',
    border: 'border-emerald-500/60',
    text: 'text-emerald-300',
    accentHex: '#10b981',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
  },
  ASSEMBLY: {
    bg: 'bg-purple-950/85',
    border: 'border-purple-500/60',
    text: 'text-purple-300',
    accentHex: '#a855f7',
    icon: <Wrench className="w-3.5 h-3.5 text-purple-400 shrink-0" />,
  },
  SINK: {
    bg: 'bg-rose-950/85',
    border: 'border-rose-500/60',
    text: 'text-rose-300',
    accentHex: '#f43f5e',
    icon: <Package className="w-3.5 h-3.5 text-rose-400 shrink-0" />,
  },
};

function getPortCoordinates(
  block: CustomBlock,
  portId: string,
  portType: 'INPUT' | 'OUTPUT'
): { x: number; y: number } {
  const ports = portType === 'INPUT' ? block.inputs : block.outputs;
  const idx = Math.max(
    0,
    ports.findIndex(p => p.id === portId)
  );
  const count = Math.max(1, ports.length);
  const y = block.y + ((idx + 1) / (count + 1)) * block.height;
  const x = portType === 'INPUT' ? block.x : block.x + block.width;
  return { x, y };
}

function buildSimulinkBezier(x1: number, y1: number, x2: number, y2: number): {
  pathD: string;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
} {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
  const c1x = x1 + dx;
  const c1y = y1;
  const c2x = x2 - dx;
  const c2y = y2;
  return {
    pathD: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    c1x,
    c1y,
    c2x,
    c2y,
  };
}

export interface CustomLayoutBuilderProps {
  currentPlantSimulationState?: PlantSimulationState;
  environment?: TwinEnvironment;
  isAdmin?: boolean;
  onApplyLayoutToPlantTwin?: (blocks: CustomBlock[], connections: CustomConnection[]) => void;
  onProposeLayoutChange?: (
    blocks: CustomBlock[],
    connections: CustomConnection[],
    title: string,
    description: string
  ) => void;
  onSwitchToPhysicalTwinView?: () => void;
}

export const CustomLayoutBuilder: React.FC<CustomLayoutBuilderProps> = ({
  currentPlantSimulationState,
  environment = 'SIMULATION',
  isAdmin = true,
  onApplyLayoutToPlantTwin,
  onProposeLayoutChange,
  onSwitchToPhysicalTwinView,
}) => {
  const [layoutState, setLayoutState] = useState<CustomLayoutState>(() => {
    try {
      const saved = localStorage.getItem('aerotwin_custom_simulink_layout');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.blocks?.length) return parsed;
      }
    } catch {
      // fallback
    }
    return createDefaultCustomLayout();
  });

  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedConnId, setSelectedConnId] = useState<string | null>(null);
  const [connectingSource, setConnectingSource] = useState<{
    blockId: string;
    portId: string;
  } | null>(null);
  const [cursorCanvasPos, setCursorCanvasPos] = useState<{ x: number; y: number } | null>(null);
  const [draggedBlockId, setDraggedBlockId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [applySuccessMessage, setApplySuccessMessage] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1.0);
  const [snapToGrid, setSnapToGrid] = useState<boolean>(true);
  const [paletteSearch, setPaletteSearch] = useState<string>('');
  const [proposalNote, setProposalNote] = useState<string>('');
  const [showProposalBar, setShowProposalBar] = useState<boolean>(false);

  // Undo / Redo snapshot stacks (topology snapshots without transient entities)
  const [undoStack, setUndoStack] = useState<Array<{ blocks: CustomBlock[]; connections: CustomConnection[] }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ blocks: CustomBlock[]; connections: CustomConnection[] }>>([]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(layoutState);
  stateRef.current = layoutState;

  const requiresAdminProposal = environment === 'PRODUCTION' && !isAdmin;

  const pushHistorySnapshot = useCallback((curr: CustomLayoutState) => {
    setUndoStack(prev => [
      ...prev.slice(-24),
      {
        blocks: curr.blocks.map(b => ({ ...b })),
        connections: curr.connections.map(c => ({ ...c })),
      },
    ]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack(prev => {
      if (prev.length === 0) return prev;
      const snapshot = prev[prev.length - 1];
      setRedoStack(r => [
        ...r.slice(-24),
        {
          blocks: stateRef.current.blocks.map(b => ({ ...b })),
          connections: stateRef.current.connections.map(c => ({ ...c })),
        },
      ]);
      setLayoutState(curr => ({
        ...curr,
        blocks: snapshot.blocks,
        connections: snapshot.connections,
      }));
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack(prev => {
      if (prev.length === 0) return prev;
      const snapshot = prev[prev.length - 1];
      setUndoStack(u => [
        ...u.slice(-24),
        {
          blocks: stateRef.current.blocks.map(b => ({ ...b })),
          connections: stateRef.current.connections.map(c => ({ ...c })),
        },
      ]);
      setLayoutState(curr => ({
        ...curr,
        blocks: snapshot.blocks,
        connections: snapshot.connections,
      }));
      return prev.slice(0, -1);
    });
  }, []);

  // Convert current physical plant twin stations & active connections into editable Simulink blocks
  const handleLoadActiveTwinLayout = () => {
    if (!currentPlantSimulationState?.stations) {
      setLayoutState(createDefaultCustomLayout());
      return;
    }

    pushHistorySnapshot(stateRef.current);

    const stations = currentPlantSimulationState.stations;
    const blocks: CustomBlock[] = [];
    const connections: CustomConnection[] = [];

    for (const st of Object.values(stations)) {
      let category: CustomBlockCategory = 'PROCESSING';
      if (st.type === 'truck_source') category = 'SOURCE';
      else if (st.type === 'inventory_fifo' || st.type === 'buffer_fifo' || st.type === 'entity_queue') category = 'QUEUE';
      else if (st.type.includes('transporter')) category = 'TRANSPORT';
      else if (st.type === 'quality_control') category = 'QUALITY';
      else if (st.type === 'converge_join') category = 'ROUTING';
      else if (st.type === 'final_assembly' || st.type === 'packaging') category = 'ASSEMBLY';
      else if (st.type === 'sink_dispatch') category = 'SINK';

      const inputs: CustomPort[] =
        category === 'SOURCE'
          ? []
          : st.type === 'converge_join'
          ? [
              { id: 'in-1', type: 'INPUT', label: 'Line 1 (RM1)' },
              { id: 'in-2', type: 'INPUT', label: 'Line 2 (RM2)' },
              { id: 'in-3', type: 'INPUT', label: 'Line 3 (RM3)' },
            ]
          : [{ id: 'in-1', type: 'INPUT', label: 'Infeed' }];

      const outputs: CustomPort[] =
        category === 'SINK' ? [] : [{ id: 'out-1', type: 'OUTPUT', label: 'Outfeed' }];

      blocks.push({
        id: st.id,
        name: st.name,
        tag: st.simulinkTag || st.name.toUpperCase().replace(/\s+/g, '_'),
        category,
        subType: st.type,
        x: Math.round(st.x * 1.45),
        y: Math.round(st.y * 1.35),
        width: Math.max(168, st.width + 54),
        height: st.type === 'converge_join' ? 108 : 88,
        inputs,
        outputs,
        cycleTimeSeconds: st.nominalProcessingTime > 0 ? st.nominalProcessingTime : 4.0,
        queueCapacity: st.maxQueueCapacity || (st.isQueue ? 60 : 15),
        failureRatePerHour: 0.02,
        powerKw: 15.0,
        costPerHour: 45.0,
        colorTheme: category.toLowerCase(),
        currentlyProcessing: st.currentlyProcessingCount,
        inQueue: st.currentQueueCount,
        processedCount: st.processedToday,
        blockedCount: 0,
        utilization: st.utilization,
        status: st.status === 'BUSY' ? 'BUSY' : st.status === 'MAINTENANCE_REQUIRED' ? 'FAULT' : 'IDLE',
        processingTimeRemaining: st.processingTimeRemaining,
        assignedOperatorName: st.assignedOperator,
      });
    }

    const activeEdges =
      currentPlantSimulationState.customConnections && currentPlantSimulationState.customConnections.length > 0
        ? currentPlantSimulationState.customConnections
        : DEFAULT_PLANT_CONNECTIONS;

    const convergePortCounter = new Map<string, number>();

    for (const edge of activeEdges) {
      const fromBlock = blocks.find(b => b.id === edge.from);
      const toBlock = blocks.find(b => b.id === edge.to);
      if (fromBlock && toBlock) {
        let toPortId = edge.toPortId || 'in-1';
        if (toBlock.inputs.length > 1 && !edge.toPortId) {
          const idx = convergePortCounter.get(toBlock.id) || 0;
          toPortId = toBlock.inputs[Math.min(idx, toBlock.inputs.length - 1)].id;
          convergePortCounter.set(toBlock.id, idx + 1);
        }
        connections.push({
          id: edge.id || `conn-${edge.from}-${edge.to}`,
          fromBlockId: edge.from,
          fromPortId: edge.fromPortId || 'out-1',
          toBlockId: edge.to,
          toPortId,
          transferRateSeconds: edge.transferRateSeconds || 1.5,
          activeEntities: 0,
        });
      }
    }

    setLayoutState({
      blocks,
      connections,
      entities: [],
      isRunning: false,
      simulationSpeed: 1,
      simulatedSeconds: 0,
      totalCompletedCount: 0,
      systemWipCount: 0,
      bottleneckBlockId: null,
    });
    setSelectedBlockId(null);
    setSelectedConnId(null);
    setZoom(0.75);
    setApplySuccessMessage(
      `Loaded Active Physical Plant Twin (${blocks.length} blocks, ${connections.length} wires) onto Simulink Canvas.`
    );
    setTimeout(() => setApplySuccessMessage(null), 4000);
  };

  const handleApplyOrPropose = () => {
    if (layoutState.blocks.length === 0) {
      setApplySuccessMessage('Add at least one block to the canvas before applying to the Physical Plant Twin.');
      setTimeout(() => setApplySuccessMessage(null), 3500);
      return;
    }

    if (requiresAdminProposal) {
      if (!showProposalBar) {
        setShowProposalBar(true);
        return;
      }
      if (onProposeLayoutChange) {
        const title = `Custom Plant Layout Proposal (${layoutState.blocks.length} Blocks, ${layoutState.connections.length} Wires)`;
        const description =
          proposalNote.trim() ||
          `Proposed topology update with ${layoutState.blocks.length} stations and ${layoutState.connections.length} wired links. All live production entities will remain preserved upon admin approval.`;
        onProposeLayoutChange(layoutState.blocks, layoutState.connections, title, description);
        setShowProposalBar(false);
        setProposalNote('');
        setApplySuccessMessage(
          'Production Layout Proposal submitted for Admin approval! Stored production entities will remain preserved once approved.'
        );
        setTimeout(() => setApplySuccessMessage(null), 5000);
      }
      return;
    }

    if (onApplyLayoutToPlantTwin) {
      onApplyLayoutToPlantTwin(layoutState.blocks, layoutState.connections);
      setApplySuccessMessage(
        environment === 'PRODUCTION'
          ? `Layout applied to Live Production Physical Plant Twin (${layoutState.blocks.length} blocks, ${layoutState.connections.length} wires) — all active stored entities preserved!`
          : `Layout applied directly to ${environment} Physical Plant Twin (${layoutState.blocks.length} blocks, ${layoutState.connections.length} wires)!`
      );
      setTimeout(() => setApplySuccessMessage(null), 5000);
    }
  };

  // Simulation loop for standalone preview on Simulink canvas
  useEffect(() => {
    let lastTime = performance.now();
    const interval = setInterval(() => {
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      const safeDt = Math.min(0.2, Math.max(0.01, dt));
      setLayoutState(prev => tickCustomLayoutSimulation(prev, safeDt));
    }, 100);
    return () => clearInterval(interval);
  }, []);

  // Save draft to localStorage
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem('aerotwin_custom_simulink_layout', JSON.stringify(layoutState));
      } catch {
        // ignore
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [layoutState]);

  // Keyboard shortcuts: Delete selected block/wire, Escape cancels wiring
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        setConnectingSource(null);
        setSelectedBlockId(null);
        setSelectedConnId(null);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedBlockId) {
          e.preventDefault();
          handleDeleteBlock(selectedBlockId);
        } else if (selectedConnId) {
          e.preventDefault();
          handleDeleteConnection(selectedConnId);
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBlockId, selectedConnId, handleUndo, handleRedo]);

  const handleTogglePlay = () => {
    setLayoutState(prev => ({ ...prev, isRunning: !prev.isRunning }));
  };

  const handleResetSim = () => {
    setLayoutState(prev => ({
      ...prev,
      blocks: prev.blocks.map(b => ({
        ...b,
        currentlyProcessing: 0,
        inQueue: b.category === 'SOURCE' ? 120 : 0,
        processedCount: 0,
        status: 'IDLE',
        processingTimeRemaining: 0,
      })),
      entities: [],
      simulatedSeconds: 0,
      totalCompletedCount: 0,
      systemWipCount: 0,
    }));
  };

  const handleSpeedChange = (speed: number) => {
    setLayoutState(prev => ({ ...prev, simulationSpeed: speed }));
  };

  // Add block from Simulink library
  const handleAddBlockFromTemplate = (tpl: BlockTemplate) => {
    pushHistorySnapshot(stateRef.current);
    const id = `blk-${tpl.subType}-${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 90 + 10)}`;

    // Place cleanly near viewport center or offset from selected block
    const sel = stateRef.current.blocks.find(b => b.id === selectedBlockId);
    const baseX = sel ? sel.x + sel.width + 70 : 120 + (stateRef.current.blocks.length % 5) * 230;
    const baseY = sel ? sel.y : 100 + Math.floor(stateRef.current.blocks.length / 5) * 140;
    const grid = snapToGrid ? 20 : 1;

    const newBlock: CustomBlock = {
      id,
      name: tpl.name,
      tag: tpl.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
      category: tpl.category,
      subType: tpl.subType,
      description: tpl.description,
      x: Math.round(Math.min(2050, Math.max(40, baseX)) / grid) * grid,
      y: Math.round(Math.min(1300, Math.max(40, baseY)) / grid) * grid,
      width: tpl.width || 176,
      height: tpl.height || 92,
      inputs: tpl.inputs.map(p => ({ ...p })),
      outputs: tpl.outputs.map(p => ({ ...p })),
      cycleTimeSeconds: tpl.cycleTimeSeconds,
      queueCapacity: tpl.queueCapacity,
      failureRatePerHour: 0.02,
      powerKw: tpl.powerKw,
      costPerHour: tpl.costPerHour,
      colorTheme: tpl.category.toLowerCase(),
      currentlyProcessing: 0,
      inQueue: tpl.category === 'SOURCE' ? 120 : 0,
      processedCount: 0,
      blockedCount: 0,
      utilization: 0,
      status: 'IDLE',
      processingTimeRemaining: 0,
    };

    setLayoutState(prev => ({
      ...prev,
      blocks: [...prev.blocks, newBlock],
    }));
    setSelectedBlockId(id);
    setSelectedConnId(null);
  };

  const handleDuplicateSelected = () => {
    if (!selectedBlockId) return;
    const src = stateRef.current.blocks.find(b => b.id === selectedBlockId);
    if (!src) return;
    pushHistorySnapshot(stateRef.current);
    const id = `blk-copy-${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 90 + 10)}`;
    const copy: CustomBlock = {
      ...src,
      id,
      name: `${src.name} (Copy)`,
      x: Math.min(2100, src.x + 40),
      y: Math.min(1350, src.y + 40),
      inputs: src.inputs.map(p => ({ ...p })),
      outputs: src.outputs.map(p => ({ ...p })),
      processedCount: 0,
      currentlyProcessing: 0,
      inQueue: src.category === 'SOURCE' ? 120 : 0,
    };
    setLayoutState(prev => ({ ...prev, blocks: [...prev.blocks, copy] }));
    setSelectedBlockId(id);
  };

  const handleDeleteBlock = (blockId: string) => {
    pushHistorySnapshot(stateRef.current);
    setLayoutState(prev => ({
      ...prev,
      blocks: prev.blocks.filter(b => b.id !== blockId),
      connections: prev.connections.filter(
        c => c.fromBlockId !== blockId && c.toBlockId !== blockId
      ),
      entities: prev.entities.filter(e => e.currentBlockId !== blockId),
    }));
    if (selectedBlockId === blockId) setSelectedBlockId(null);
  };

  const handleDeleteConnection = (connId: string) => {
    pushHistorySnapshot(stateRef.current);
    setLayoutState(prev => ({
      ...prev,
      connections: prev.connections.filter(c => c.id !== connId),
    }));
    if (selectedConnId === connId) setSelectedConnId(null);
  };

  // Topological Auto-Arrange (Simulink-style left-to-right column alignment)
  const handleAutoArrange = () => {
    if (layoutState.blocks.length === 0) return;
    pushHistorySnapshot(stateRef.current);

    const blocks = stateRef.current.blocks;
    const connections = stateRef.current.connections;
    const inDegree = new Map<string, number>();
    const adj = new Map<string, string[]>();
    blocks.forEach(b => {
      inDegree.set(b.id, 0);
      adj.set(b.id, []);
    });
    connections.forEach(c => {
      if (adj.has(c.fromBlockId) && inDegree.has(c.toBlockId)) {
        adj.get(c.fromBlockId)!.push(c.toBlockId);
        inDegree.set(c.toBlockId, (inDegree.get(c.toBlockId) || 0) + 1);
      }
    });

    const layer = new Map<string, number>();
    const queue: string[] = [];
    blocks.forEach(b => {
      if ((inDegree.get(b.id) || 0) === 0 || b.category === 'SOURCE') {
        layer.set(b.id, 0);
        queue.push(b.id);
      }
    });

    const visited = new Set<string>();
    while (queue.length > 0) {
      const curr = queue.shift()!;
      visited.add(curr);
      const currLayer = layer.get(curr) || 0;
      for (const nextId of adj.get(curr) || []) {
        const nextL = Math.max(layer.get(nextId) || 0, currLayer + 1);
        layer.set(nextId, Math.min(nextL, 12));
        if (!visited.has(nextId)) {
          queue.push(nextId);
        }
      }
    }

    const columns = new Map<number, CustomBlock[]>();
    blocks.forEach(b => {
      const col = layer.get(b.id) ?? 0;
      if (!columns.has(col)) columns.set(col, []);
      columns.get(col)!.push(b);
    });

    const positioned = new Map<string, { x: number; y: number }>();
    columns.forEach((colBlocks, colIdx) => {
      colBlocks.sort((a, b) => a.y - b.y);
      colBlocks.forEach((b, rowIdx) => {
        positioned.set(b.id, {
          x: 60 + colIdx * 240,
          y: 60 + rowIdx * 140,
        });
      });
    });

    setLayoutState(prev => ({
      ...prev,
      blocks: prev.blocks.map(b => {
        const pos = positioned.get(b.id);
        return pos ? { ...b, x: pos.x, y: pos.y } : b;
      }),
    }));
  };

  // Port click for wiring
  const handlePortClick = (blockId: string, portId: string, type: 'INPUT' | 'OUTPUT') => {
    if (type === 'OUTPUT') {
      setConnectingSource({ blockId, portId });
      setSelectedConnId(null);
    } else if (type === 'INPUT' && connectingSource) {
      if (connectingSource.blockId === blockId) {
        setConnectingSource(null);
        return;
      }

      const exists = layoutState.connections.some(
        c =>
          c.fromBlockId === connectingSource.blockId &&
          c.fromPortId === connectingSource.portId &&
          c.toBlockId === blockId &&
          c.toPortId === portId
      );

      if (!exists) {
        pushHistorySnapshot(stateRef.current);
        const newConn: CustomConnection = {
          id: `conn-${connectingSource.blockId}-${blockId}-${Date.now().toString(36).slice(-4)}`,
          fromBlockId: connectingSource.blockId,
          fromPortId: connectingSource.portId,
          toBlockId: blockId,
          toPortId: portId,
          transferRateSeconds: 1.5,
          activeEntities: 0,
        };

        setLayoutState(prev => ({
          ...prev,
          connections: [...prev.connections, newConn],
        }));
        setSelectedConnId(newConn.id);
        setSelectedBlockId(null);
      }
      setConnectingSource(null);
    }
  };

  const clientToCanvasCoords = (clientX: number, clientY: number) => {
    const el = canvasRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: (clientX - rect.left + el.scrollLeft) / zoom,
      y: (clientY - rect.top + el.scrollTop) / zoom,
    };
  };

  const handleBlockMouseDown = (e: React.MouseEvent, block: CustomBlock) => {
    e.stopPropagation();
    setSelectedBlockId(block.id);
    setSelectedConnId(null);
    setDraggedBlockId(block.id);
    const pt = clientToCanvasCoords(e.clientX, e.clientY);
    setDragOffset({
      x: pt.x - block.x,
      y: pt.y - block.y,
    });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent) => {
    const pt = clientToCanvasCoords(e.clientX, e.clientY);
    if (connectingSource) {
      setCursorCanvasPos(pt);
    }
    if (!draggedBlockId) return;

    const rawX = Math.max(20, Math.min(2300, pt.x - dragOffset.x));
    const rawY = Math.max(20, Math.min(1450, pt.y - dragOffset.y));
    const step = snapToGrid ? 20 : 1;
    const snappedX = Math.round(rawX / step) * step;
    const snappedY = Math.round(rawY / step) * step;

    setLayoutState(prev => ({
      ...prev,
      blocks: prev.blocks.map(b =>
        b.id === draggedBlockId ? { ...b, x: snappedX, y: snappedY } : b
      ),
    }));
  };

  const handleCanvasMouseUp = () => {
    setDraggedBlockId(null);
  };

  const handleLoadPreset = (presetName: string) => {
    pushHistorySnapshot(stateRef.current);
    if (presetName === 'blank') {
      setLayoutState({
        blocks: [],
        connections: [],
        entities: [],
        isRunning: false,
        simulationSpeed: 1,
        simulatedSeconds: 0,
        totalCompletedCount: 0,
        systemWipCount: 0,
        bottleneckBlockId: null,
      });
      setSelectedBlockId(null);
      setSelectedConnId(null);
    } else if (presetName === 'parallel_dual') {
      const base = createDefaultCustomLayout();
      // Parallel dual-branch line with Diverter -> (Lathe + Heat Treatment) -> Merge -> QC -> Sink
      const blocks: CustomBlock[] = [
        { ...base.blocks[0], id: 'blk-src', x: 40, y: 180 },
        {
          ...base.blocks[1],
          id: 'blk-div',
          name: '2-Way Flow Diverter',
          tag: 'FLOW_SPLITTER',
          category: 'ROUTING',
          subType: 'flow_splitter',
          x: 270,
          y: 175,
          height: 100,
          inputs: [{ id: 'in-1', type: 'INPUT', label: 'In' }],
          outputs: [
            { id: 'out-1', type: 'OUTPUT', label: 'Line A' },
            { id: 'out-2', type: 'OUTPUT', label: 'Line B' },
          ],
          cycleTimeSeconds: 0.5,
        },
        { ...base.blocks[2], id: 'blk-cnc-a', name: 'CNC Lathe Cell A', x: 510, y: 80, cycleTimeSeconds: 5.0 },
        {
          ...base.blocks[2],
          id: 'blk-heat-b',
          name: 'Heat Treatment & Robot',
          tag: 'HEAT_TREAT_ROBOT',
          category: 'TREATMENT',
          subType: 'heat_treatment',
          x: 510,
          y: 280,
          cycleTimeSeconds: 4.5,
        },
        {
          ...base.blocks[3],
          id: 'blk-merge',
          name: 'Flow Merge Cell',
          tag: 'CONVERGE_JOIN',
          category: 'ROUTING',
          subType: 'converge_join',
          x: 760,
          y: 175,
          height: 100,
          inputs: [
            { id: 'in-1', type: 'INPUT', label: 'A' },
            { id: 'in-2', type: 'INPUT', label: 'B' },
          ],
          outputs: [{ id: 'out-1', type: 'OUTPUT', label: 'Out' }],
          cycleTimeSeconds: 0.5,
        },
        { ...base.blocks[4], id: 'blk-qc', x: 990, y: 180 },
        { ...base.blocks[5], id: 'blk-sink', x: 1220, y: 180 },
      ];
      const connections: CustomConnection[] = [
        { id: 'c1', fromBlockId: 'blk-src', fromPortId: 'out-1', toBlockId: 'blk-div', toPortId: 'in-1', transferRateSeconds: 1.2, activeEntities: 0 },
        { id: 'c2', fromBlockId: 'blk-div', fromPortId: 'out-1', toBlockId: 'blk-cnc-a', toPortId: 'in-1', transferRateSeconds: 1.5, activeEntities: 0 },
        { id: 'c3', fromBlockId: 'blk-div', fromPortId: 'out-2', toBlockId: 'blk-heat-b', toPortId: 'in-1', transferRateSeconds: 1.5, activeEntities: 0 },
        { id: 'c4', fromBlockId: 'blk-cnc-a', fromPortId: 'out-1', toBlockId: 'blk-merge', toPortId: 'in-1', transferRateSeconds: 1.5, activeEntities: 0 },
        { id: 'c5', fromBlockId: 'blk-heat-b', fromPortId: 'out-1', toBlockId: 'blk-merge', toPortId: 'in-2', transferRateSeconds: 1.5, activeEntities: 0 },
        { id: 'c6', fromBlockId: 'blk-merge', fromPortId: 'out-1', toBlockId: 'blk-qc', toPortId: 'in-1', transferRateSeconds: 1.2, activeEntities: 0 },
        { id: 'c7', fromBlockId: 'blk-qc', fromPortId: 'out-1', toBlockId: 'blk-sink', toPortId: 'in-1', transferRateSeconds: 1.5, activeEntities: 0 },
      ];
      setLayoutState({
        blocks,
        connections,
        entities: [],
        isRunning: true,
        simulationSpeed: 1,
        simulatedSeconds: 0,
        totalCompletedCount: 0,
        systemWipCount: 0,
        bottleneckBlockId: null,
      });
      setSelectedBlockId(null);
      setSelectedConnId(null);
    } else {
      setLayoutState(createDefaultCustomLayout());
      setSelectedBlockId(null);
      setSelectedConnId(null);
    }
  };

  const selectedBlock = layoutState.blocks.find(b => b.id === selectedBlockId);
  const selectedConnection = layoutState.connections.find(c => c.id === selectedConnId);

  const groupedLibrary = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    const filtered = q
      ? BLOCK_LIBRARY.filter(
          t =>
            t.name.toLowerCase().includes(q) ||
            t.category.toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q)
        )
      : BLOCK_LIBRARY;

    const map = new Map<CustomBlockCategory, BlockTemplate[]>();
    for (const tpl of filtered) {
      if (!map.has(tpl.category)) map.set(tpl.category, []);
      map.get(tpl.category)!.push(tpl);
    }
    return Array.from(map.entries());
  }, [paletteSearch]);

  return (
    <div className="flex flex-col h-[820px] bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
      {/* Top Simulink Studio Controls Toolbar */}
      <div className="bg-slate-900 border-b border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 bg-gradient-to-tr from-cyan-600 to-indigo-600 text-white rounded-lg">
            <Cpu className="w-4 h-4" />
          </div>
          <div>
            <span className="font-bold text-white text-sm flex items-center gap-2 flex-wrap">
              Simulink Plant Topology Studio
              <span className="text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-800 px-2 py-0.5 rounded-full font-mono">
                {layoutState.blocks.length} Blocks • {layoutState.connections.length} Wires
              </span>
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full font-mono border ${
                  requiresAdminProposal
                    ? 'bg-amber-950 text-amber-300 border-amber-700'
                    : 'bg-emerald-950 text-emerald-300 border-emerald-700'
                }`}
              >
                {requiresAdminProposal
                  ? 'PRODUCTION: Admin Proposal Required'
                  : `${environment}: Direct Apply Enabled`}
              </span>
            </span>
            <p className="text-[11px] text-slate-400">
              Click output port (right) → input port (left) to wire • Drag blocks with grid snap • Del removes selection
            </p>
          </div>
        </div>

        {/* Execution & Editing Toolbar */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleTogglePlay}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 shadow transition ${
              layoutState.isRunning
                ? 'bg-amber-600 hover:bg-amber-500 text-white'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
          >
            {layoutState.isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>{layoutState.isRunning ? 'Pause' : 'Simulate'}</span>
          </button>

          <button
            type="button"
            onClick={handleResetSim}
            className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition"
            title="Reset Preview Counters"
          >
            <RotateCcw className="w-3.5 h-3.5 text-cyan-400" />
          </button>

          <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5">
            {[1, 5, 15].map(spd => (
              <button
                key={spd}
                type="button"
                onClick={() => handleSpeedChange(spd)}
                className={`px-1.5 py-1 rounded text-[10px] font-mono font-bold transition ${
                  layoutState.simulationSpeed === spd
                    ? 'bg-cyan-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {/* Undo / Redo / Snap / Auto-Arrange / Zoom */}
          <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={undoStack.length === 0}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              title="Redo (Ctrl+Shift+Z)"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSnapToGrid(s => !s)}
              className={`p-1 rounded transition ${
                snapToGrid ? 'bg-cyan-900/70 text-cyan-300' : 'text-slate-400 hover:bg-slate-800'
              }`}
              title={`Snap to 20px Grid (${snapToGrid ? 'ON' : 'OFF'})`}
            >
              <Grid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleAutoArrange}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
              title="Auto-Arrange Simulink Layout"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(z => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
              className="p-1 rounded text-slate-300 hover:bg-slate-800"
              title="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="text-[10px] font-mono text-slate-300 px-1">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom(z => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
              className="p-1 rounded text-slate-300 hover:bg-slate-800"
              title="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <select
            onChange={e => handleLoadPreset(e.target.value)}
            defaultValue="default"
            className="bg-slate-800 border border-slate-700 text-slate-200 text-xs rounded-lg px-2 py-1.5 font-medium"
          >
            <option value="default">Preset: 6-Stage Aerospace Line</option>
            <option value="parallel_dual">Preset: Parallel Dual-Branch Line</option>
            <option value="blank">New Blank Sheet</option>
          </select>

          <button
            type="button"
            onClick={handleLoadActiveTwinLayout}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-800/80 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
            title="Load all active stations and connections from the Physical Plant Twin"
          >
            <Layers className="w-3.5 h-3.5 text-cyan-400" />
            <span>Load Active Twin</span>
          </button>

          <button
            type="button"
            onClick={handleApplyOrPropose}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-lg transition border ${
              requiresAdminProposal
                ? 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white border-amber-400/50'
                : 'bg-gradient-to-r from-cyan-600 via-indigo-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white border-cyan-400/40'
            }`}
          >
            {requiresAdminProposal ? (
              <>
                <Send className="w-3.5 h-3.5" />
                <span>Propose Layout Change (Admin Approval)</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-cyan-200" />
                <span>Apply Layout to Physical Plant Twin</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Inline Production Proposal Submission Bar (for Non-Admin Operators in Production) */}
      {showProposalBar && requiresAdminProposal && (
        <div className="bg-amber-950/80 border-b border-amber-600/60 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              <strong>Production Mode Governance:</strong> Submitting {layoutState.blocks.length} blocks &{' '}
              {layoutState.connections.length} wires for Admin approval. Stored entities remain preserved when applied.
            </span>
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-md">
            <input
              type="text"
              value={proposalNote}
              onChange={e => setProposalNote(e.target.value)}
              placeholder="Reason for layout modification (optional)..."
              className="flex-1 bg-slate-950 border border-amber-700/70 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
            />
            <button
              type="button"
              onClick={handleApplyOrPropose}
              className="px-3 py-1 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-lg transition shrink-0"
            >
              Submit Proposal
            </button>
            <button
              type="button"
              onClick={() => setShowProposalBar(false)}
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Real-time Layout Application / Proposal Feedback Banner */}
      {applySuccessMessage && (
        <div className="bg-gradient-to-r from-emerald-950 via-slate-900 to-cyan-950 border-b border-emerald-500/50 px-4 py-2 flex items-center justify-between text-xs text-emerald-200 shadow-md">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <strong className="text-white font-bold">{applySuccessMessage}</strong>
          </div>
          {onSwitchToPhysicalTwinView && !requiresAdminProposal && (
            <button
              type="button"
              onClick={onSwitchToPhysicalTwinView}
              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-md text-xs flex items-center gap-1 transition"
            >
              <span>View Physical Plant Twin</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main Workspace (Palette + Simulink Sheet + Inspector) */}
      <div className="flex flex-1 overflow-hidden relative">
        {/* Left Side: Categorized, Searchable Simulink Block Library */}
        <div className="w-64 bg-slate-900/95 border-r border-slate-800 p-3 overflow-y-auto space-y-3 shrink-0 text-xs">
          <div className="space-y-2">
            <div className="font-bold uppercase text-[10px] tracking-wider flex items-center justify-between text-cyan-400">
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Simulink Library ({BLOCK_LIBRARY.length})
              </span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                type="text"
                value={paletteSearch}
                onChange={e => setPaletteSearch(e.target.value)}
                placeholder="Search blocks (CNC, AGV, Robot...)"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-8 pr-2.5 py-1.5 text-[11px] text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          {groupedLibrary.map(([cat, templates]) => {
            const catStyle = CATEGORY_STYLES[cat];
            return (
              <div key={cat} className="space-y-1.5">
                <span className={`text-[10px] font-bold uppercase tracking-wide ${catStyle.text}`}>
                  {CATEGORY_LABELS[cat]}
                </span>
                {templates.map(tpl => (
                  <button
                    key={tpl.key}
                    type="button"
                    onClick={() => handleAddBlockFromTemplate(tpl)}
                    className="w-full text-left p-2 bg-slate-950 hover:bg-slate-800/90 border border-slate-800 hover:border-cyan-600/60 rounded-lg flex items-center justify-between group transition"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {catStyle.icon}
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-200 group-hover:text-cyan-300 truncate text-[11px]">
                          {tpl.name}
                        </div>
                        <div className="text-[9px] text-slate-500 truncate">
                          {tpl.cycleTimeSeconds}s • {tpl.inputs.length} in / {tpl.outputs.length} out
                        </div>
                      </div>
                    </div>
                    <Plus className="w-3.5 h-3.5 text-slate-500 group-hover:text-cyan-400 shrink-0 ml-1" />
                  </button>
                ))}
              </div>
            );
          })}
        </div>

        {/* Center: Simulink Interactive Sheet */}
        <div
          ref={canvasRef}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onClick={() => {
            if (connectingSource) setConnectingSource(null);
            setSelectedBlockId(null);
            setSelectedConnId(null);
          }}
          className="flex-1 bg-slate-950 overflow-auto relative select-none cursor-crosshair min-w-0 w-full"
        >
          {/* Zoomable World Plane */}
          <div
            style={{
              width: `${2500 * zoom}px`,
              height: `${1650 * zoom}px`,
              position: 'relative',
            }}
          >
            <div
              style={{
                width: '2500px',
                height: '1650px',
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
                backgroundImage:
                  'radial-gradient(circle, rgba(56, 189, 248, 0.22) 1px, transparent 1px), linear-gradient(to right, rgba(30, 41, 59, 0.25) 1px, transparent 1px), linear-gradient(to bottom, rgba(30, 41, 59, 0.25) 1px, transparent 1px)',
                backgroundSize: '20px 20px, 100px 100px, 100px 100px',
              }}
              className="relative"
            >
              {/* Wire Connections (SVG Layer) */}
              <svg className="absolute inset-0 w-[2500px] h-[1650px] pointer-events-none z-10">
                <defs>
                  <marker
                    id="wire-arrow"
                    viewBox="0 0 10 10"
                    refX="7"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 8 5 L 0 9 z" fill="#06b6d4" />
                  </marker>
                  <marker
                    id="wire-arrow-selected"
                    viewBox="0 0 10 10"
                    refX="7"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 8 5 L 0 9 z" fill="#facc15" />
                  </marker>
                </defs>

                {layoutState.connections.map(conn => {
                  const fromBlock = layoutState.blocks.find(b => b.id === conn.fromBlockId);
                  const toBlock = layoutState.blocks.find(b => b.id === conn.toBlockId);
                  if (!fromBlock || !toBlock) return null;

                  const start = getPortCoordinates(fromBlock, conn.fromPortId, 'OUTPUT');
                  const end = getPortCoordinates(toBlock, conn.toPortId, 'INPUT');
                  const { pathD, c1x, c1y, c2x, c2y } = buildSimulinkBezier(start.x, start.y, end.x, end.y);
                  const isConnSelected = selectedConnId === conn.id;

                  return (
                    <g key={conn.id} className="pointer-events-auto group">
                      {/* Hitbox for clicking wire */}
                      <path
                        d={pathD}
                        fill="none"
                        stroke="transparent"
                        strokeWidth="18"
                        className="cursor-pointer"
                        onClick={e => {
                          e.stopPropagation();
                          setSelectedConnId(conn.id);
                          setSelectedBlockId(null);
                        }}
                        role="button"
                        aria-label={`Select wire from ${fromBlock.name} to ${toBlock.name}`}
                      />
                      {/* Visible Wire */}
                      <path
                        d={pathD}
                        fill="none"
                        stroke={isConnSelected ? '#facc15' : '#0284c7'}
                        strokeWidth={isConnSelected ? '3.5' : '2.5'}
                        strokeDasharray={isConnSelected ? undefined : '7 3'}
                        markerEnd={isConnSelected ? 'url(#wire-arrow-selected)' : 'url(#wire-arrow)'}
                        className="group-hover:stroke-cyan-400 transition"
                      />

                      {/* Active Flow Particles */}
                      {layoutState.entities
                        .filter(e => e.currentConnectionId === conn.id)
                        .map(ent => {
                          const t = ent.wireProgressRatio ?? 0;
                          const px =
                            Math.pow(1 - t, 3) * start.x +
                            3 * Math.pow(1 - t, 2) * t * c1x +
                            3 * (1 - t) * Math.pow(t, 2) * c2x +
                            Math.pow(t, 3) * end.x;
                          const py =
                            Math.pow(1 - t, 3) * start.y +
                            3 * Math.pow(1 - t, 2) * t * c1y +
                            3 * (1 - t) * Math.pow(t, 2) * c2y +
                            Math.pow(t, 3) * end.y;

                          return (
                            <circle
                              key={ent.id}
                              cx={px}
                              cy={py}
                              r="5"
                              fill="#38bdf8"
                              stroke="#0f172a"
                              strokeWidth="1.5"
                            />
                          );
                        })}
                    </g>
                  );
                })}

                {/* Live Rubber-Band Connecting Wire Preview */}
                {connectingSource && (() => {
                  const fromBlock = layoutState.blocks.find(b => b.id === connectingSource.blockId);
                  if (!fromBlock) return null;
                  const start = getPortCoordinates(fromBlock, connectingSource.portId, 'OUTPUT');
                  const target = cursorCanvasPos || { x: start.x + 80, y: start.y };
                  const { pathD } = buildSimulinkBezier(start.x, start.y, target.x, target.y);
                  return (
                    <g>
                      <path
                        d={pathD}
                        fill="none"
                        stroke="#22d3ee"
                        strokeWidth="2.5"
                        strokeDasharray="5 4"
                      />
                      <circle cx={start.x} cy={start.y} r="6" fill="#22d3ee" />
                      <circle cx={target.x} cy={target.y} r="4.5" fill="#facc15" />
                    </g>
                  );
                })()}
              </svg>

              {/* Render Simulink Blocks */}
              {layoutState.blocks.map(block => {
                const isSelected = block.id === selectedBlockId;
                const style = CATEGORY_STYLES[block.category] || CATEGORY_STYLES.PROCESSING;

                return (
                  <div
                    key={block.id}
                    onMouseDown={e => handleBlockMouseDown(e, block)}
                    onClick={e => e.stopPropagation()}
                    style={{
                      transform: `translate3d(${block.x}px, ${block.y}px, 0)`,
                      width: `${block.width}px`,
                      height: `${block.height}px`,
                    }}
                    className={`absolute z-20 rounded-xl border p-2.5 shadow-xl transition-shadow flex flex-col justify-between cursor-move select-none ${
                      isSelected
                        ? 'border-cyan-400 ring-2 ring-cyan-500/60 shadow-cyan-950/80 bg-slate-900'
                        : `${style.border} ${style.bg} hover:border-slate-400`
                    }`}
                  >
                    {/* Header */}
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {style.icon}
                        <span className="font-bold text-white text-[11px] truncate">{block.name}</span>
                      </div>
                      <span
                        className={`text-[8px] font-mono px-1.5 py-0.5 rounded font-bold shrink-0 ${
                          block.status === 'BUSY'
                            ? 'bg-cyan-950 text-cyan-300 border border-cyan-800'
                            : block.status === 'STARVED'
                            ? 'bg-slate-900 text-slate-400 border border-slate-800'
                            : 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                        }`}
                      >
                        {block.status}
                      </span>
                    </div>

                    {/* Live Metrics */}
                    <div className="grid grid-cols-3 gap-1 text-[9px] bg-slate-950/80 rounded-lg p-1 border border-slate-800/80">
                      <div>
                        <span className="text-slate-500 block">Queue</span>
                        <strong className="text-amber-300 font-mono text-[10px]">{block.inQueue}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Active</span>
                        <strong className="text-cyan-300 font-mono text-[10px]">{block.currentlyProcessing}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Done</span>
                        <strong className="text-emerald-400 font-mono text-[10px]">{block.processedCount}</strong>
                      </div>
                    </div>

                    {/* Footer telemetry */}
                    <div className="flex items-center justify-between text-[8px] text-slate-400 font-mono">
                      <span>Cycle: {block.cycleTimeSeconds}s</span>
                      <span>Util: {block.utilization}%</span>
                    </div>

                    {/* Multi-Port Inputs (Left Edge) */}
                    {block.inputs.map((port, idx) => {
                      const topPct = ((idx + 1) / (block.inputs.length + 1)) * 100;
                      const isWireTarget = Boolean(connectingSource && connectingSource.blockId !== block.id);
                      return (
                        <button
                          key={port.id}
                          type="button"
                          title={`Input: ${port.label} (Click to connect)`}
                          style={{ top: `${topPct}%` }}
                          onMouseDown={e => e.stopPropagation()}
                          onClick={e => {
                            e.stopPropagation();
                            handlePortClick(block.id, port.id, 'INPUT');
                          }}
                          className={`absolute -left-2.5 -translate-y-1/2 w-5 h-5 rounded-full border-2 transition flex items-center justify-center shadow-lg z-30 ${
                            isWireTarget
                              ? 'bg-emerald-500 border-white scale-125 animate-pulse'
                              : 'bg-slate-900 border-cyan-500 hover:bg-cyan-400 hover:scale-125'
                          }`}
                        >
                          <div className="w-1.5 h-1.5 rounded-full bg-white" />
                        </button>
                      );
                    })}

                    {/* Multi-Port Outputs (Right Edge) */}
                    {block.outputs.map((port, idx) => {
                      const topPct = ((idx + 1) / (block.outputs.length + 1)) * 100;
                      const isActiveOut =
                        connectingSource?.blockId === block.id && connectingSource?.portId === port.id;
                      return (
                        <button
                          key={port.id}
                          type="button"
                          title={`Output: ${port.label} (Click to start wiring)`}
                          style={{ top: `${topPct}%` }}
                          onMouseDown={e => e.stopPropagation()}
                          onClick={e => {
                            e.stopPropagation();
                            handlePortClick(block.id, port.id, 'OUTPUT');
                          }}
                          className={`absolute -right-2.5 -translate-y-1/2 w-5 h-5 rounded-full border-2 transition flex items-center justify-center shadow-lg z-30 ${
                            isActiveOut
                              ? 'bg-amber-400 border-white scale-125'
                              : 'bg-slate-900 border-cyan-500 hover:bg-cyan-400 hover:scale-125'
                          }`}
                        >
                          <div className="w-1.5 h-1.5 rounded-full bg-white" />
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Side: Precision Block & Connection Properties Inspector */}
        <div className="w-72 bg-slate-900/95 border-l border-slate-800 p-3.5 overflow-y-auto shrink-0 text-xs space-y-3.5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="font-bold text-white flex items-center gap-1.5 text-xs">
              <Sliders className="w-3.5 h-3.5 text-cyan-400" />
              <span>{selectedConnection ? 'Wire Signal Inspector' : 'Block Properties Inspector'}</span>
            </span>
          </div>

          {selectedBlock ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[10px] font-mono bg-slate-950 px-2.5 py-1.5 rounded-lg border border-slate-800">
                <span className="text-slate-400">Category:</span>
                <span className="text-cyan-300 font-bold">{selectedBlock.category}</span>
              </div>

              <div>
                <label className="text-slate-400 text-[10px] block mb-1">Block Name</label>
                <input
                  type="text"
                  value={selectedBlock.name ?? ''}
                  onChange={e => {
                    const val = e.target.value;
                    setLayoutState(prev => ({
                      ...prev,
                      blocks: prev.blocks.map(b =>
                        b.id === selectedBlock.id ? { ...b, name: val } : b
                      ),
                    }));
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white font-medium"
                />
              </div>

              <div>
                <label className="text-slate-400 text-[10px] block mb-1">Simulink Tag</label>
                <input
                  type="text"
                  value={selectedBlock.tag ?? ''}
                  onChange={e => {
                    const val = e.target.value;
                    setLayoutState(prev => ({
                      ...prev,
                      blocks: prev.blocks.map(b =>
                        b.id === selectedBlock.id ? { ...b, tag: val } : b
                      ),
                    }));
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-cyan-300 font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">Cycle Time (s)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.2"
                    max="600"
                    value={selectedBlock.cycleTimeSeconds ?? 4}
                    onChange={e => {
                      const val = Math.max(0.2, Number(e.target.value) || 0.5);
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, cycleTimeSeconds: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-cyan-300 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">Queue Cap.</label>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={selectedBlock.queueCapacity ?? 25}
                    onChange={e => {
                      const val = Math.max(1, Number(e.target.value) || 5);
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, queueCapacity: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-amber-300 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">Power (kW)</label>
                  <input
                    type="number"
                    min="0"
                    max="500"
                    value={selectedBlock.powerKw ?? 15}
                    onChange={e => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, powerKw: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-amber-300 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">Cost ($/hr)</label>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={selectedBlock.costPerHour ?? 45}
                    onChange={e => {
                      const val = Math.max(1, Number(e.target.value) || 1);
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, costPerHour: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-emerald-400 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">X Coord (px)</label>
                  <input
                    type="number"
                    step="10"
                    value={Math.round(selectedBlock.x)}
                    onChange={e => {
                      const val = Number(e.target.value) || 0;
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, x: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-300 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-400 text-[10px] block mb-1">Y Coord (px)</label>
                  <input
                    type="number"
                    step="10"
                    value={Math.round(selectedBlock.y)}
                    onChange={e => {
                      const val = Number(e.target.value) || 0;
                      setLayoutState(prev => ({
                        ...prev,
                        blocks: prev.blocks.map(b =>
                          b.id === selectedBlock.id ? { ...b, y: val } : b
                        ),
                      }));
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-300 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="text-slate-400 text-[10px] block mb-1">Assigned Operator</label>
                <input
                  type="text"
                  placeholder="e.g. Rajesh Sharma"
                  value={selectedBlock.assignedOperatorName || ''}
                  onChange={e => {
                    const val = e.target.value;
                    setLayoutState(prev => ({
                      ...prev,
                      blocks: prev.blocks.map(b =>
                        b.id === selectedBlock.id ? { ...b, assignedOperatorName: val } : b
                      ),
                    }));
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white"
                />
              </div>

              <div className="bg-slate-950 rounded-xl p-2.5 border border-slate-800 space-y-1.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-400">Processed:</span>
                  <strong className="text-emerald-400 font-mono">{selectedBlock.processedCount}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Queued:</span>
                  <strong className="text-amber-300 font-mono">{selectedBlock.inQueue}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Utilization:</span>
                  <strong className="text-cyan-300 font-mono">{selectedBlock.utilization}%</strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleDuplicateSelected}
                  className="py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Duplicate</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteBlock(selectedBlock.id)}
                  className="py-2 bg-rose-950/80 hover:bg-rose-900 border border-rose-800 text-rose-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          ) : selectedConnection ? (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-slate-950 border border-amber-500/40 space-y-2 text-[11px]">
                <div className="flex items-center gap-1.5 text-amber-300 font-bold">
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Signal / Material Link</span>
                </div>
                <div className="text-slate-300">
                  From:{' '}
                  <strong className="text-white">
                    {layoutState.blocks.find(b => b.id === selectedConnection.fromBlockId)?.name ||
                      selectedConnection.fromBlockId}
                  </strong>
                  <span className="text-slate-500 font-mono ml-1">({selectedConnection.fromPortId})</span>
                </div>
                <div className="text-slate-300">
                  To:{' '}
                  <strong className="text-white">
                    {layoutState.blocks.find(b => b.id === selectedConnection.toBlockId)?.name ||
                      selectedConnection.toBlockId}
                  </strong>
                  <span className="text-slate-500 font-mono ml-1">({selectedConnection.toPortId})</span>
                </div>
              </div>

              <div>
                <label className="text-slate-400 text-[10px] block mb-1">
                  Transfer Transit Time (Seconds)
                </label>
                <input
                  type="number"
                  step="0.2"
                  min="0.2"
                  max="120"
                  value={selectedConnection.transferRateSeconds ?? 1.5}
                  onChange={e => {
                    const val = Math.max(0.2, Number(e.target.value) || 0.5);
                    setLayoutState(prev => ({
                      ...prev,
                      connections: prev.connections.map(c =>
                        c.id === selectedConnection.id ? { ...c, transferRateSeconds: val } : c
                      ),
                    }));
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-cyan-300 font-mono"
                />
              </div>

              <button
                type="button"
                onClick={() => handleDeleteConnection(selectedConnection.id)}
                className="w-full py-2 bg-rose-950/80 hover:bg-rose-900 border border-rose-800 text-rose-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Disconnect Wire</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4 py-6 text-slate-400">
              <div className="text-center space-y-2">
                <GitMerge className="w-8 h-8 mx-auto text-slate-600" />
                <p className="text-xs text-slate-300 font-semibold">Select a Block or Wire</p>
                <p className="text-[11px] text-slate-500">
                  Click any block to inspect cycle times, power, coordinates, or operator. Click any connecting wire to edit transit time or disconnect.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5 text-[10px]">
                <div className="font-bold text-cyan-400 uppercase tracking-wider">Quick Summary</div>
                <div className="flex justify-between">
                  <span>Active Blocks:</span>
                  <strong className="text-white font-mono">{layoutState.blocks.length}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Wired Connections:</span>
                  <strong className="text-white font-mono">{layoutState.connections.length}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Preview Completed:</span>
                  <strong className="text-emerald-400 font-mono">{layoutState.totalCompletedCount}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Active Mode:</span>
                  <strong className="text-amber-300 font-mono">{environment}</strong>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
