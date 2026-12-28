Digital Twin of a Manufacturing Cell

# DigiTwin — Manufacturing Digital Twin & Production Planning Simulator

An academic / personal web-based simulator built at the **Department of Mechanical Engineering, IIEST Shibpur** to model how shop-floor operations connect with production planning concepts from **SAP PP, PEO, and PLM**.

> **Note:** This is a learning and simulation project, not a live SAP S/4HANA implementation or certified production system. All customer names, order numbers, material standards, and unit costs are **mock/sample data** created to study realistic manufacturing workflows.

---

## Why I Built This

As a Mechanical Engineering undergrad interested in manufacturing IT and SAP Manufacturing consulting, I wanted to move past textbook definitions of BOMs, MRP, routings, and change control. I built a working discrete-event factory simulator where you can actually see how raw materials flow through machines, how shortages happen, how quality defects trigger rework, and why live production lines need approval controls before changing schedules or layouts.

---

## Modeled Factory Flow (28 Workstations)

The simulator models a sample **Electro-Hydraulic Actuator Assembly (`DT-ASSY-HYD-100`)** built across three parallel machining lines that converge into final assembly, packaging, and dispatch:

Line 1 (RM1 - Shaft/Spool):   Truck -> Unload -> FIFO Rack -> Conveyor -> CNC Lathe (6.0m)   -> Buffer -> QC -> \
Line 2 (RM2 - Valve Sleeve):  Truck -> Unload -> FIFO Rack -> Conveyor -> CNC Milling (4.0m) -> Buffer -> QC ->  +-> 3-Way Merge -> Final Assembly (4.0m) -> Queue -> Packaging (4.0m) -> Outfeed -> Dispatch
Line 3 (RM3 - Flange/Gear):   Truck -> Unload -> FIFO Rack -> Conveyor -> CNC Shaping (3.5m) -> Buffer -> QC -> /

Default shift: 8:00 AM – 4:00 PM (configurable), 1-hour lunch break, 120 finished units/day target (360 raw units/day across RM1–RM3).
Custom Layout Studio: Drag-and-drop canvas with 22 block types (machining, robotics, heat/surface treatment, buffers, routing/diverters, QC, assembly, conveyors, docks) to test alternative routings and apply them back to the simulator.
How It Maps to SAP Manufacturing Concepts
Concept	How It Is Modeled in This Project
Material Master	11 sample part records (raw bar stocks, cast preforms, steel plates, seals/fasteners, machined sub-assemblies, finished assembly) with UoM, lead time, unit cost, safety stock, on-hand qty, and allocated qty.
Bill of Materials (BOM)	3-level BOM (Level 0 Finished Assembly → Level 1 Sub-Assemblies/Kits → Level 2 Raw Materials & Fasteners) with quantity-per-parent and scrap allowance %.
Work Centers & Routings	28 stations with cycle times, queue capacities, labor/equipment unloading options (manual crew, forklift, overhead crane), bottleneck detection, and an editable routing canvas.
MRP Calculation	Explodes net open demand from a selected work order down the BOM, accounts for scrap %, Available-to-Promise (On-Hand − Allocated), scheduled inbound trucks, and safety stock, then rounds planned orders to lot sizes of 10 and flags Release PO or Expedite Delivery actions.
Production Orders	Sample work orders with status tracking (PLANNED → ALLOCATED → RELEASED → IN_PRODUCTION → COMPLETED / ON_HOLD), priority, due date, assigned line, and contract value.
Discrete vs. Repetitive vs. Process	Primarily Discrete Manufacturing (countable serialized assemblies built from multi-level BOMs). Includes a toggle between Demand Pull (JIT) and Steady Continuous Flow conveyor pacing to compare against repetitive-line flow concepts. Does not simulate bulk chemical/process plants, though it models scrap yield, thermal/surface treatment blocks, and continuous sensor monitoring.
Change Management (ECR / ECN)	Role-based approval workflow in Live Production mode: operators cannot directly edit shift targets, conveyor modes, simulation speed, or plant layouts. Changes are submitted as proposals, approved/rejected by admins, and applied live without losing active WIP items—with every action logged in an audit trail.
Quality & Traceability (QM)	3-stage QC check with a rework loop (Check I → Check II Scrap/Rework → Rework Cell → Check III), tracking First Pass Yield (FPY), Rolled Throughput Yield (RTY), tolerance/roughness/hardness checks, and serialized IDs (RM[line]-[YYYY/MM/DD][HH:MM]-[Seq]) exportable to CSV.
Maintenance & Energy (PM Basics)	Condition monitoring for vibration, temperature, motor current, acoustic emission, and tool flank wear, plus fault injection/repair, Remaining Useful Life estimates, and basic energy cost tracking (kWh and ₹/unit).
Three Operating Modes (Environment Separation)
To reflect how real factories separate live operations from testing and audits:
Live Production: Locked to today's calendar date with a single server-synchronized clock shared across connected users. Non-admin operators cannot step the clock, change speed, or directly alter conveyor mode or layout.
Simulation Sandbox: Open calendar (past, present, or future dates). Anyone can edit shift schedules, dispatch modes, or custom plant layouts directly to run what-if experiments.
Historical Playback: Restricted strictly to dates prior to today for reviewing past shifts and audit scenarios.
Key Features at a Glance
Interactive 28-Station Factory View with live WIP animation, queue buildup, bottleneck highlighting, and per-station sensor inspection.
MRP & Unit Economics View with multi-level BOM explosion, shortage alerts, sample work orders, and cost breakdown.
Simulink-Style Layout Builder (22 blocks, undo/redo, zoom, snap-to-grid, wire inspector) that updates the physical twin while preserving in-progress items.
Role-Based Access & Audit Trail with operator sign-up/login, password change with visibility toggle, 4 designated project admins, approval queues, and PDF audit export (deletion restricted to the project lead admin).
CSV Traceability & Shift Reports tracking daily output, arrears rollover (without double-counting at shift close), scrap, and energy usage.
Limitations & What I Learned
This uses sample aerospace-style data to make the BOM and work orders concrete—it is not integrated with real PLCs, machines, or a live ERP system.
MRP logic currently focuses on single-order multi-level explosion and basic lot sizing (multiple of 10), without full finite-capacity scheduling across competing work orders.
Building this taught me how tightly master data accuracy, scrap allowances, line balancing, and controlled change approvals affect real shop-floor output and WIP stability.
Running Locally
Bash
# Install dependencies
npm install

# Start the development server (runs backend + frontend on port 3000)
npm run dev

# Build for production
npm run build
Note: Configure .env from .env.example if enabling optional cloud sync or server-side features.

# Project Team
Department of Mechanical Engineering, IIEST Shibpur
Sayandip Mallick (2023MEB017)
Nilesh Banik (2023MEB003)
Soumyajit Chakraborty (2023MEB015)
Chitrayan Biswas (2023MEB019)
