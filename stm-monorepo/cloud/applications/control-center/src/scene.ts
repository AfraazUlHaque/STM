/** Top-down drawing of the junction. One unit is one metre; traffic keeps left. */
import { BEARINGS, ROAD, type Junction, type Vehicle } from "./sim";

const HALF = 9.4, STOP = 14, TURN = Math.PI / 2;
const LANE = { 0: 2.6, 0.5: 4.9, 1: 7.2 } as const;
const LIGHT = { GREEN: "#76b900", YELLOW: "#ffc400", RED: "#ff3b3b" };
const PAINT = ["#e8e8e8", "#9fb4c7", "#c94f3d", "#3f78a8", "#d8c08a", "#6d7278"];

const blocks: [number, number, number, number, number][] = [];
{
  let s = 5;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (const qx of [-1, 1]) for (const qy of [-1, 1])
    for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++)
      if (r() > 0.14) blocks.push([qx * (17 + i * 19) + (qx < 0 ? -15 : 0), qy * (17 + j * 19) + (qy < 0 ? -15 : 0), 11 + r() * 4, 11 + r() * 4, r()]);
}

export function draw(g: CanvasRenderingContext2D, w: number, h: number, dpr: number, j: Junction) {
  const k = Math.max(Math.min(w, h) / 118, 3);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#0b0b0b";
  g.fillRect(0, 0, w, h);
  g.translate(w / 2, h / 2);
  g.scale(k, k);
  const far = Math.max(w, h) / k;

  for (const [x, y, a, b, t] of blocks) {
    g.fillStyle = t > 0.82 ? "#10200a" : "#161616";
    g.fillRect(x, y, a, b);
    g.strokeStyle = t > 0.82 ? "#1f3b10" : "#242424";
    g.lineWidth = 0.25;
    g.strokeRect(x, y, a, b);
    if (t <= 0.82) { g.fillStyle = "#1d1d1d"; g.fillRect(x + 1.5, y + 1.5, a * 0.45, b * 0.45); }
  }
  g.fillStyle = "#262626";
  g.fillRect(-HALF, -far, HALF * 2, far * 2);
  g.fillRect(-far, -HALF, far * 2, HALF * 2);

  const corridor = j.mode === "GREEN_CORRIDOR" ? j.vehicles.find((v) => v.emv && v.d > -40 && j.light(v.from) !== "RED") : undefined;
  BEARINGS.forEach((b, i) => {
    g.save();
    g.rotate(i * TURN);
    if (corridor?.from === b) {
      g.fillStyle = "#76b90040";
      g.fillRect(0.4, -far, HALF - 0.8, far + 50);
    }
    g.strokeStyle = "#8a8a8a"; g.lineWidth = 0.3;
    g.beginPath(); g.moveTo(0, -far); g.lineTo(0, -STOP); g.stroke();
    g.setLineDash([3, 4]); g.strokeStyle = "#5c5c5c";
    g.beginPath(); g.moveTo(4.9, -STOP); g.lineTo(4.9, -far); g.moveTo(-4.9, -STOP); g.lineTo(-4.9, -far); g.stroke();
    g.setLineDash([]);
    g.fillStyle = "#bdbdbd";
    for (let x = -HALF + 0.7; x < HALF - 0.5; x += 1.7) g.fillRect(x, -STOP + 1, 0.9, 2.6);
    const c = LIGHT[j.light(b)];
    g.fillStyle = c;
    g.fillRect(0.5, -STOP - 0.3, HALF - 1, 0.9);
    g.globalAlpha = 0.16;
    g.beginPath(); g.arc(HALF + 2.4, -STOP - 1, 4.4, 0, 7); g.fill();
    g.globalAlpha = 1;
    g.fillStyle = "#000"; g.fillRect(HALF + 0.9, -STOP - 2.6, 3, 3.2);
    g.fillStyle = c; g.beginPath(); g.arc(HALF + 2.4, -STOP - 1, 1.15, 0, 7); g.fill();
    g.restore();
  });

  const seen = j.confidence >= 0.7;
  for (const v of j.vehicles) if (!v.emv) vehicle(g, v, seen, j);
  for (const v of j.vehicles) if (v.emv) vehicle(g, v, seen, j);

  // Lower camera confidence means thicker smog over the picture.
  const smog = Math.max(0, 0.92 - j.confidence);
  if (smog > 0.02) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = `rgba(150,140,120,${Math.min(0.6, smog * 1.05)})`;
    g.fillRect(0, 0, w, h);
  }
}

function vehicle(g: CanvasRenderingContext2D, v: Vehicle, seen: boolean, j: Junction) {
  g.save();
  g.rotate(BEARINGS.indexOf(v.from) * TURN);
  g.translate(LANE[v.lane], -STOP - v.d);
  const w = v.wid, l = v.len; // nose at y = 0, tail behind it
  g.fillStyle = "#fff2b818";
  g.beginPath(); g.moveTo(-w / 2, 0); g.lineTo(-w, 7); g.lineTo(w, 7); g.lineTo(w / 2, 0); g.fill();
  const body = v.emv ? "#ffffff" : v.type === "AutoRickshaw" ? "#2f9e44" : v.type === "Bus" ? "#d9480f" : PAINT[Math.floor(v.hue * PAINT.length)];
  g.fillStyle = body;
  g.beginPath(); g.roundRect(-w / 2, -l, w, l, Math.min(0.5, w / 3)); g.fill();
  if (v.type === "AutoRickshaw") { g.fillStyle = "#ffd43b"; g.fillRect(-w / 2 + 0.1, -l + 0.3, w - 0.2, l * 0.6); }
  else if (v.type === "Motorcycle") { g.fillStyle = "#111"; g.beginPath(); g.arc(0, -l * 0.55, 0.42, 0, 7); g.fill(); }
  else { g.fillStyle = "#0009"; g.fillRect(-w / 2 + 0.2, -l * 0.3, w - 0.4, Math.min(1, l * 0.14)); g.fillRect(-w / 2 + 0.2, -l + 0.35, w - 0.4, 0.5); }
  if (v.v < 1 && v.d > 0) { g.fillStyle = "#ff3b3b"; g.fillRect(-w / 2, -l - 0.15, w * 0.3, 0.4); g.fillRect(w / 2 - w * 0.3, -l - 0.15, w * 0.3, 0.4); }
  if (v.emv) {
    g.fillStyle = "#e03131"; g.fillRect(-0.28, -l * 0.72, 0.56, 1.9); g.fillRect(-0.95, -l * 0.72 + 0.67, 1.9, 0.56);
    const on = Math.floor(j.t * 5) % 2 === 0;
    g.fillStyle = on ? "#ff3b3b" : "#3b82ff"; g.fillRect(on ? -0.9 : 0.1, -l * 0.36, 0.8, 0.55);
    g.globalAlpha = 0.22; g.beginPath(); g.arc(0, -l / 2, 6 + (on ? 1.2 : 0), 0, 7); g.fill(); g.globalAlpha = 1;
  } else if (v.d > 0 && v.d < ROAD) {
    g.strokeStyle = seen ? "#76b900" : "#b5a98a77"; g.lineWidth = 0.16;
    if (!seen) g.setLineDash([0.6, 0.8]);
    g.strokeRect(-w / 2 - 0.4, -l - 0.4, w + 0.8, l + 0.8);
  }
  g.restore();
}
