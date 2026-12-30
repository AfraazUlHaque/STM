import { useEffect, useReducer, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { InternalBearing, PriorityClass } from "@stm/layer3/contracts/types";
import { BEARINGS, Junction, type Mode } from "./sim";
import { draw } from "./scene";
import "./styles.css";

const junction = new Junction();
for (let i = 0; i < 900; i++) junction.step(0.05); // open on a busy road, not an empty one
junction.log = [];

const MODE: Record<Mode, string> = {
  NORMAL_MAX_PRESSURE: "Max pressure", GREEN_CORRIDOR: "Green corridor", HISTORICAL_FALLBACK: "Historical timing",
  SAFE_DEFAULT: "Safe default", FIXED_TIMER: "Fixed timer",
};
const name = (b: InternalBearing) => b[0] + b.slice(1).toLowerCase();
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

function Road({ speed }: { speed: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rate = useRef(speed);
  rate.current = speed;
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext("2d")!;
    let id = 0, last = performance.now();
    const loop = (now: number) => {
      const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      let left = Math.min(0.1, (now - last) / 1000) * rate.current;
      last = now;
      while (left > 0.0001) { const dt = Math.min(0.05, left); junction.step(dt); left -= dt; }
      draw(g, w, h, dpr, junction);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
  return <canvas ref={ref} role="img" aria-label="Top-down view of the crossing with simulated traffic" />;
}

function App() {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [speed, setSpeed] = useState(() => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 2));
  const [cls, setCls] = useState<PriorityClass>("CRITICAL");
  const [raw, setRaw] = useState(false);
  useEffect(() => { const id = setInterval(tick, 200); return () => clearInterval(id); }, []);

  const j = junction;
  const act = (f: () => void) => () => { f(); tick(); };
  const scores = BEARINGS.map((b) => ({ b, score: j.score(b), q: Math.round(j.queue(b)) }));
  const top = Math.max(60, ...scores.map((s) => s.score));
  const word = j.stage === "GREEN" ? `${j.phase === "NS" ? "North–south" : "East–west"} green` : j.stage === "YELLOW" ? "Yellow, clearing" : "All red";

  return (
    <>
      <header>
        <h1>ITO Crossing</h1>
        <p>STM control centre. Simulated traffic, live decision engine.</p>
        <div className="row" role="group" aria-label="Simulation speed">
          {[0, 1, 2, 6].map((s) => <button key={s} aria-pressed={speed === s} onClick={() => setSpeed(s)}>{s ? `${s}×` : "Pause"}</button>)}
        </div>
      </header>
      <main>
        <section className="road" aria-label="Junction">
          <Road speed={speed} />
          {j.tokens().map((t) => <div key={t.emvId} className="emv">{t.emvId} from the {t.targetPhaseId.toLowerCase()}, {t.etaSeconds}s away</div>)}
        </section>

        <section className="now">
          <div className={`signal ${j.stage}`}>
            <div><strong>{word}</strong><span>{MODE[j.mode]}</span></div>
            <b>{Math.max(0, Math.ceil(j.left))}</b>
          </div>
          <p className="why">{j.reason}</p>
          <h2>Pressure by approach</h2>
          <dl className="bars">
            {scores.map(({ b, score, q }) => (
              <div key={b}>
                <dt>{name(b)}</dt>
                <dd><i style={{ width: `${(score / top) * 100}%` }} className={j.light(b)} /></dd>
                <dd className="n">{Math.round(score)}</dd>
                <dd className="n q">{q} m queue</dd>
              </div>
            ))}
          </dl>
          <div className="stats">
            <div><b>{j.averageWait().toFixed(0)}s</b>average wait, last {j.waits.length} vehicles</div>
            <div><b>{j.lastEmv ? `${j.lastEmv.seconds.toFixed(0)}s` : "–"}</b>last ambulance, dispatch to crossing</div>
          </div>
        </section>

        <section className="ctl">
          <h2>Send an ambulance</h2>
          <div className="row" role="group" aria-label="Priority">
            {(["CRITICAL", "HIGH", "NORMAL"] as const).map((c) => <button key={c} aria-pressed={cls === c} onClick={() => setCls(c)}>{c[0] + c.slice(1).toLowerCase()}</button>)}
          </div>
          <div className="send">
            {BEARINGS.map((b) => <button key={b} className="go" onClick={act(() => j.dispatch(b, cls))}>From {b.toLowerCase()}</button>)}
          </div>
          <p className="hint">Send two from crossing roads and the engine’s conflict index picks who goes first.</p>
        </section>

        <section className="ctl">
          <h2>Change the conditions</h2>
          <div className="row" role="group" aria-label="Signal control">
            <button aria-pressed={j.adaptive} onClick={act(() => j.setAdaptive(true))}>Engine</button>
            <button aria-pressed={!j.adaptive} onClick={act(() => j.setAdaptive(false))}>Fixed timer</button>
          </div>
          <label htmlFor="conf">Camera confidence <b>{Math.round(j.confidence * 100)}%</b></label>
          <input id="conf" type="range" min={40} max={98} value={Math.round(j.confidence * 100)} onChange={(e) => { j.setConfidence(+e.target.value / 100); tick(); }} />
          <label htmlFor="dem">Traffic <b>{j.demand.toFixed(1)}×</b></label>
          <input id="dem" type="range" min={3} max={18} value={Math.round(j.demand * 10)} onChange={(e) => { j.demand = +e.target.value / 10; tick(); }} />
          <p className="hint">Below 70% confidence the engine stops trusting the cameras and uses historical timing.</p>
        </section>

        <section className="ctl wide">
          <div className="row split">
            <h2>{raw ? "Snapshot sent to dashboards" : "What happened"}</h2>
            <button onClick={() => setRaw(!raw)}>{raw ? "Show events" : "Show JSON"}</button>
          </div>
          {raw ? <pre tabIndex={0}>{JSON.stringify(j.snapshot(), null, 2)}</pre> : (
            <ol tabIndex={0} aria-label="Event log">
              {j.log.length === 0 && <li>Nothing yet. The next signal change will show here.</li>}
              {j.log.map((l, i) => <li key={`${l.t}-${i}`} className={l.kind}><time>{clock(l.t)}</time>{l.text}</li>)}
            </ol>
          )}
        </section>
      </main>
      <footer>Phase choice, green time, corridor and safety checks run from <code>edge/layer3-decision</code>. Vehicles, cameras and tokens are simulated in your browser.</footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
