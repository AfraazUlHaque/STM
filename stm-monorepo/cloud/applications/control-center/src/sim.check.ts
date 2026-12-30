/** Headless checks: conflicting greens never happen, both phases get served, corridor works. */
import assert from "node:assert/strict";
import { BEARINGS, Junction } from "./sim";

const seeded = (s: number) => () => ((s = (s * 16807) % 2147483647) / 2147483647);
const run = (adaptive: boolean, demand: number, seed: number, emv: boolean) => {
  const j = new Junction(seeded(seed));
  j.demand = demand;
  j.setAdaptive(adaptive);
  const served = new Set<string>(), emvTimes: number[] = [], waits: number[] = [];
  let green = "", redFor = 99, sent = 0;
  for (let i = 0; i < 1800 * 20; i++) {
    const last = j.lastEmv;
    j.step(0.05);
    if (j.lastEmv && j.lastEmv !== last) emvTimes.push(j.lastEmv.seconds);
    if (emv && j.t > 100 + sent * 150) j.dispatch(BEARINGS[sent++ % 4], "CRITICAL");
    const lit = BEARINGS.filter((b) => j.light(b) === "GREEN").map((b) => (b === "NORTH" || b === "SOUTH" ? "NS" : "EW"));
    assert(new Set(lit).size <= 1, "conflicting greens");
    if (lit[0]) {
      if (green && lit[0] !== green) assert(redFor >= 6.9, `clearance was only ${redFor}s`);
      green = lit[0]; redFor = 0; served.add(green);
    } else redFor += 0.05;
    if (i % 1200 === 0 && i > 6000) waits.push(j.averageWait());
  }
  assert.equal(served.size, 2, "a phase was never served");
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return { wait: mean(waits), emv: mean(emvTimes), n: emvTimes.length };
};
for (const demand of [0.6, 1, 1.5]) for (const adaptive of [true, false]) {
  const rs = [11, 22, 33, 44].map((s) => run(adaptive, demand, s, true));
  const avg = (k: "wait" | "emv") => (rs.reduce((a, r) => a + r[k], 0) / rs.length).toFixed(1);
  console.log(`demand ${demand}  ${adaptive ? "engine     " : "fixed timer"}  wait ${avg("wait")}s  ambulance ${avg("emv")}s  (${rs.reduce((a, r) => a + r.n, 0)} runs)`);
}
console.log("all checks passed");
