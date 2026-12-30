# Control centre

**Live demo:** https://afraazulhaque.github.io/STM/

A browser dashboard for one STM junction. It runs the real Layer 3 engine
(`edge/layer3-decision`) against simulated traffic, so it needs no backend.

```bash
pnpm install                          # from stm-monorepo/
pnpm --filter control-center dev      # local dev server
pnpm --filter control-center test     # headless checks
pnpm --filter control-center build    # static site in dist/
```

| Part | Real or simulated |
|---|---|
| Phase choice, green time, corridor, conflict index, confidence gate, safety gate | Real: imported from `edge/layer3-decision` |
| Vehicles, queues, camera confidence, ambulance tokens | Simulated in `src/sim.ts` |
| Dashboard payload | `stm.l5.snapshot.v1` from `@stm/contracts` |

## Clearance and the safety gate

The Safety Supervisor rejects any plan that conflicts with the active green phase.
Called with the old phase on every cycle, it would never let the signal change. Here a
rejection starts the 5s yellow and 2s all-red. The plan is validated again once every
approach is red, then applied.

## Checks

`pnpm test` simulates 30 minutes per run and fails if two conflicting approaches are ever
green together, if clearance is cut short, or if a phase is never served. It also prints
average waits for the engine and a 30s fixed timer.
