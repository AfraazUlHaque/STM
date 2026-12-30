/**
 * Browser-side junction: simulated road + the REAL Layer 3 engine.
 *
 * The road (vehicles, queues, ambulance) is simulated. Every signal decision comes from
 * edge/layer3-decision, called in the same order as its orchestrator:
 *   sense -> confidence gate -> corridor / max-pressure -> safety gate -> actuate
 *
 * The Safety Supervisor refuses any plan that conflicts with the phase that is still
 * green. Here that refusal starts the yellow (5s) + all-red (2s) clearance. Once every
 * approach is red the plan is validated again and applied.
 */
import type { Bearing, ExecutionMode, L5Snapshot, Phase, PlanType } from "@stm/contracts";
import { maxPressure } from "@stm/layer3/optimizer/index";
import { priorityScore } from "@stm/layer3/heuristics/index";
import { conflictIndex, corridorPlan, resolveConflict } from "@stm/layer3/routing/index";
import { CLEARANCE, SafetySupervisor } from "@stm/layer3/safety/index";
import { confidenceGate, safeDefault } from "@stm/layer3/resilience/index";
import {
  approachToPhase, BEARING_TO_WIRE, VEHICLE_WEIGHTS,
  type ApproachData, type EmergencyToken, type HistoricalTimingPlan, type InternalBearing,
  type Layer2Payload, type PriorityClass, type ProposedPlan, type VehicleType,
} from "@stm/layer3/contracts/types";

export const BEARINGS: InternalBearing[] = ["NORTH", "EAST", "SOUTH", "WEST"];
export const ROAD = 110; // metres of approach the cameras see
const EMV_START = 240;
const EXIT = -140;
const FIXED_GREEN = 30;

const SPEC: Record<VehicleType, { len: number; wid: number; v: number; share: number }> = {
  Motorcycle: { len: 2.1, wid: 0.9, v: 12, share: 0.3 },
  Car: { len: 4.3, wid: 1.8, v: 12, share: 0.38 },
  AutoRickshaw: { len: 2.8, wid: 1.4, v: 9, share: 0.2 },
  MiniTruck: { len: 5.4, wid: 2, v: 10, share: 0.05 },
  Bus: { len: 11, wid: 2.4, v: 9, share: 0.05 },
  HeavyTruck: { len: 9, wid: 2.4, v: 8, share: 0.02 },
  Ambulance: { len: 5.6, wid: 2, v: 14, share: 0 },
};

export interface Vehicle {
  id: number; type: VehicleType; from: InternalBearing; lane: 0 | 1 | 0.5;
  d: number; // metres to the stop line; negative once past it
  v: number; wait: number; len: number; wid: number; vmax: number; hue: number;
  emv?: { id: string; cls: PriorityClass; born: number };
}
export type Light = "GREEN" | "YELLOW" | "RED";
export type Mode = ExecutionMode | "FIXED_TIMER";
export interface LogLine { t: number; text: string; kind: "plan" | "guard" | "emv" | "vision" }

const PLAN_TYPE: Record<Mode, PlanType> = {
  NORMAL_MAX_PRESSURE: "MAX_PRESSURE", GREEN_CORRIDOR: "EMERGENCY", SAFE_DEFAULT: "SAFE_DEFAULT",
  HISTORICAL_FALLBACK: "TOD_FALLBACK", FIXED_TIMER: "TOD_FALLBACK",
};
// Same sample history the engine's own mock generator uses.
const HISTORY: HistoricalTimingPlan[] = [
  { phaseId: "NORTH", recommendedGreenTime: 45, historicalDemand: 60 },
  { phaseId: "SOUTH", recommendedGreenTime: 30, historicalDemand: 40 },
  { phaseId: "EAST", recommendedGreenTime: 35, historicalDemand: 50 },
  { phaseId: "WEST", recommendedGreenTime: 30, historicalDemand: 45 },
];

export class Junction {
  t = 0;
  vehicles: Vehicle[] = [];
  phase: Phase = "NS";
  stage: Light = "GREEN"; // RED = all-red
  left = 12;
  greenFor = 12;
  mode: Mode = "NORMAL_MAX_PRESSURE";
  reason = "Starting up.";
  adaptive = true;
  confidence = 0.92;
  demand = 1;
  log: LogLine[] = [];
  waits: number[] = [];
  lastEmv: { id: string; seconds: number } | null = null;

  private safety = new SafetySupervisor();
  private pending: ProposedPlan | null = null;
  private ids = 1;

  constructor(private random: () => number = Math.random) {}

  light(b: InternalBearing): Light {
    return approachToPhase(b) === this.phase ? this.stage : "RED";
  }

  // ---- sensing: what Layer 2 would report ----
  sense(): Layer2Payload {
    return {
      junctionId: "DEL_DL_ITO_01",
      timestamp: new Date().toISOString(),
      cvConfidenceScore: this.confidence,
      approaches: BEARINGS.map((b) => this.approach(b)),
    };
  }
  approach(b: InternalBearing): ApproachData {
    const seen = this.vehicles.filter((v) => v.from === b && v.d > 0 && v.d <= ROAD && !v.emv);
    const counts = new Map<VehicleType, number>();
    let metres = 0, wait = 0;
    for (const v of seen) {
      counts.set(v.type, (counts.get(v.type) ?? 0) + 1);
      metres += v.len + 2;
      wait = Math.max(wait, v.wait);
    }
    return {
      approachId: b,
      spatialOccupancyPct: Math.min(100, (metres / (2 * ROAD)) * 100),
      detections: [...counts].map(([type, count]) => ({ type, count })),
      waitingTimeSeconds: wait,
      arrivalRatePerMin: this.rate(b) * 60,
    };
  }
  score(b: InternalBearing) { return priorityScore(this.approach(b)); }
  queue(b: InternalBearing) {
    return this.vehicles.reduce((m, v) => (v.from === b && v.d > 0 && v.d < ROAD && v.v < 1 ? Math.max(m, v.d + v.len) : m), 0);
  }
  tokens(): EmergencyToken[] {
    return this.vehicles.filter((v) => v.emv && v.d > 0).map((v) => ({
      emvId: v.emv!.id, priorityClass: v.emv!.cls, etaSeconds: Math.round(v.d / v.vmax),
      cryptographicToken: "SIMULATED", targetPhaseId: v.from,
    }));
  }

  // ---- decision: Layer 3, in orchestrator order ----
  private decide() {
    if (!this.adaptive) {
      const next: InternalBearing = this.phase === "NS" ? "EAST" : "NORTH";
      this.pending = { approach: next, durationSeconds: FIXED_GREEN, mode: "SAFE_DEFAULT" };
      this.reason = `Fixed timer: ${FIXED_GREEN} seconds each way, whatever the queue.`;
      return this.clear();
    }
    const seen = this.sense();
    const winner = resolveConflict(this.tokens());
    const fallback = confidenceGate(seen, HISTORY);
    let plan: ProposedPlan;
    if (winner) {
      plan = corridorPlan(winner);
      this.reason = `${winner.emvId} is ${winner.etaSeconds}s away from the ${winner.targetPhaseId.toLowerCase()}. Conflict index ${conflictIndex(winner)}.`;
    } else if (fallback) {
      plan = fallback;
      this.reason = `Camera confidence is ${Math.round(this.confidence * 100)}%, below the 70% gate. Using historical timing.`;
    } else {
      plan = maxPressure(seen);
      const s = (b: InternalBearing) => Math.round(this.score(b));
      this.reason = `Pressure is ${s("NORTH") + s("SOUTH")} north–south against ${s("EAST") + s("WEST")} east–west.`;
    }
    const verdict = this.safety.validate(plan, this.phase);
    if (verdict.safe) return this.apply(plan);
    if (plan.durationSeconds <= 0) { this.note("guard", `Blocked: ${verdict.reason}`); return this.apply(safeDefault()); }
    this.note("guard", `Safety gate held the switch until ${this.phase} clears`);
    this.pending = plan;
    this.clear();
  }
  private clear() {
    if (this.stage !== "GREEN") return;
    this.stage = "YELLOW";
    this.left = CLEARANCE.yellowSeconds;
  }
  private apply(plan: ProposedPlan) {
    this.phase = approachToPhase(plan.approach);
    this.stage = "GREEN";
    this.left = this.greenFor = plan.durationSeconds;
    this.mode = this.adaptive ? plan.mode : "FIXED_TIMER";
    this.pending = null;
    this.note("plan", `${this.phase === "NS" ? "North–south" : "East–west"} green for ${plan.durationSeconds}s`);
  }

  // ---- operator actions ----
  dispatch(from: InternalBearing, cls: PriorityClass) {
    if (this.vehicles.some((v) => v.emv && v.from === from && v.d > EMV_START - 30)) return;
    const id = `AMB-${100 + this.ids}`;
    this.vehicles.push(this.make("Ambulance", from, 0.5, EMV_START, { id, cls, born: this.t }));
    this.note("emv", `${id} dispatched from the ${from.toLowerCase()}, ${cls.toLowerCase()} priority`);
    if (this.adaptive) this.replan();
  }
  setAdaptive(on: boolean) {
    if (on === this.adaptive) return;
    this.adaptive = on;
    this.waits = [];
    this.note("plan", on ? "Engine is in control" : "Switched to a fixed timer");
    if (this.stage === "GREEN") this.left = Math.min(this.left, 1);
  }
  setConfidence(c: number) {
    const crossed = c < 0.7 !== this.confidence < 0.7;
    this.confidence = c;
    if (crossed) this.note("vision", c < 0.7 ? "Cameras degraded, historical timing takes over" : "Cameras recovered");
  }
  /** During clearance the sequence always finishes; only the plan behind it changes. */
  private replan() {
    if (this.stage === "GREEN") return this.decide();
    const winner = resolveConflict(this.tokens());
    if (winner) {
      this.pending = corridorPlan(winner);
      this.reason = `${winner.emvId} is ${winner.etaSeconds}s away from the ${winner.targetPhaseId.toLowerCase()}. Conflict index ${conflictIndex(winner)}.`;
    }
  }

  // ---- road simulation ----
  rate(b: InternalBearing) {
    const base = { NORTH: 0.3, SOUTH: 0.22, EAST: 0.17, WEST: 0.13 }[b];
    const swell = 1 + 0.6 * Math.sin(this.t / 70 + BEARINGS.indexOf(b) * 1.7);
    return base * swell * this.demand;
  }
  private make(type: VehicleType, from: InternalBearing, lane: Vehicle["lane"], d: number, emv?: Vehicle["emv"]): Vehicle {
    const s = SPEC[type];
    return { id: this.ids++, type, from, lane, d, v: s.v * 0.8, wait: 0, len: s.len, wid: s.wid, vmax: s.v, hue: this.random(), emv };
  }
  private spawn(dt: number) {
    for (const b of BEARINGS) {
      if (this.random() > this.rate(b) * dt) continue;
      let r = this.random(), type: VehicleType = "Car";
      for (const k of Object.keys(VEHICLE_WEIGHTS) as VehicleType[]) { r -= SPEC[k].share; if (r <= 0) { type = k; break; } }
      const back = ([0, 1] as const).map((l) => this.vehicles.reduce((m, v) => (v.from === b && v.lane === l ? Math.max(m, v.d + v.len) : m), 0));
      const lane = back[0] <= back[1] ? 0 : 1;
      if (back[lane] < ROAD + 20) this.vehicles.push(this.make(type, b, lane, ROAD + 25));
    }
  }
  private move(dt: number) {
    const lanes = new Map<string, Vehicle[]>();
    for (const v of this.vehicles) { const k = v.from + v.lane; (lanes.get(k) ?? lanes.set(k, []).get(k)!).push(v); }
    for (const lane of lanes.values()) {
      lane.sort((a, b) => a.d - b.d);
      lane.forEach((v, i) => {
        let want = v.vmax;
        const lead = lane[i - 1];
        if (lead) want = Math.min(want, Math.max(0, (v.d - lead.d - lead.len - 1.6) * 0.9));
        const light = this.light(v.from);
        if (v.d > 0 && (light === "RED" || (light === "YELLOW" && v.d > v.v * 1.4))) want = Math.min(want, Math.max(0, (v.d - 0.8) * 0.9));
        v.v = want < v.v ? Math.max(want, v.v - 9 * dt) : Math.min(want, v.v + 2.6 * dt);
        if (v.v < 0.6 && v.d > 0) v.wait += dt;
        const before = v.d;
        v.d -= v.v * dt;
        if (before > 0 && v.d <= 0) this.crossed(v);
      });
    }
    this.vehicles = this.vehicles.filter((v) => v.d > EXIT);
  }
  private crossed(v: Vehicle) {
    if (!v.emv) { this.waits.push(v.wait); if (this.waits.length > 80) this.waits.shift(); return; }
    this.lastEmv = { id: v.emv.id, seconds: this.t - v.emv.born };
    this.note("emv", `${v.emv.id} is through in ${this.lastEmv.seconds.toFixed(0)}s`);
    // The token is spent. Give the road a moment, then plan again.
    if (this.adaptive && this.stage === "GREEN") this.left = Math.min(this.left, 3);
  }

  step(dt: number) {
    this.t += dt;
    this.spawn(dt);
    this.move(dt);
    this.left -= dt;
    if (this.left > 0) return;
    if (this.stage === "GREEN") this.decide();
    else if (this.stage === "YELLOW") { this.stage = "RED"; this.left = CLEARANCE.allRedSeconds; }
    else {
      const plan = this.pending ?? safeDefault();
      const verdict = this.safety.validate(plan, undefined); // nothing is green now
      this.apply(verdict.safe ? plan : safeDefault());
    }
  }

  averageWait() { return this.waits.length ? this.waits.reduce((a, b) => a + b, 0) / this.waits.length : 0; }
  private note(kind: LogLine["kind"], text: string) { this.log = [{ t: this.t, text, kind }, ...this.log].slice(0, 40); }

  /** The canonical stm.l5.snapshot.v1 shape, so a live API can replace this simulation. */
  snapshot(): L5Snapshot {
    const approaches = BEARINGS.map((b) => {
      const a = this.approach(b);
      return {
        approach_id: BEARING_TO_WIRE[b] as Bearing,
        congestion_score: +(a.spatialOccupancyPct / 100).toFixed(2),
        vehicle_count: a.detections.reduce((s, d) => s + d.count, 0),
        queue_length_m: Math.round(this.queue(b)),
      };
    });
    const emv = resolveConflict(this.tokens());
    return {
      message_type: "stm.l5.snapshot.v1", intersection_id: "DEL_DL_ITO_01", code: "JN-04", name: "ITO Crossing", zone: "Central Delhi",
      active_phase: this.phase, plan_type: PLAN_TYPE[this.mode], green_duration_s: this.greenFor,
      phase_elapsed_s: this.stage === "GREEN" ? Math.max(0, Math.round(this.greenFor - this.left)) : this.greenFor,
      layer: "L3", emergency_active: !!emv, ...(emv ? { emergency_bearing: BEARING_TO_WIRE[emv.targetPhaseId] } : {}),
      congestion_score: Math.max(...approaches.map((a) => a.congestion_score)), approaches,
    };
  }
}
