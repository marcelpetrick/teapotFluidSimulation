// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Marcel Petrick
//
// Edge cases of the 2D solver that the verification runs never reach: samples outside the grid,
// parcels outside the domain, an empty pot, a pot without thermal walls, a missing performance clock.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Simulation } from '../src/sim/solver';
import { STATUS_DISCHARGED, STATUS_IN_POT } from '../src/sim/types';
import { cfgFor } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function filledField(size: number): Float64Array {
  const f = new Float64Array(size);
  for (let i = 0; i < size; i++) f[i] = i + 1;
  return f;
}

describe('solver: samples outside the grid clamp to the border', () => {
  it('u samples below-left and above-right equal the nearest corner samples', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    const { nx, ny, h } = sim;
    const u = filledField((nx + 1) * ny);
    expect(sim.sampleU(u, -5 * h, -5 * h)).toBe(sim.sampleU(u, 0, 0.5 * h));
    const far = sim.sampleU(u, (nx + 5) * h, (ny + 5) * h);
    expect(far).toBe(sim.sampleU(u, nx * h, (ny - 0.5) * h));
    expect(Number.isFinite(far)).toBe(true);
  });

  it('v samples below-left and above-right equal the nearest corner samples', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    const { nx, ny, h } = sim;
    const v = filledField(nx * (ny + 1));
    expect(sim.sampleV(v, -5 * h, -5 * h)).toBe(sim.sampleV(v, 0.5 * h, 0));
    const far = sim.sampleV(v, (nx + 5) * h, (ny + 5) * h);
    expect(far).toBe(sim.sampleV(v, (nx - 0.5) * h, ny * h));
  });
});

describe('solver: degenerate states', () => {
  it('a pot with every parcel discharged reports zero means instead of NaN', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    const setStatus = (sim as unknown as { setStatus(p: number, s: number): void }).setStatus.bind(sim);
    for (let p = 0; p < sim.n; p++) setStatus(p, STATUS_DISCHARGED);
    expect(sim.statusCounts()[STATUS_IN_POT]).toBe(0);
    const d = sim.diagnostics();
    expect(d.meanTemperature).toBe(0);
    expect(d.representedDrift).toBe(0);
    expect(d.meanParticlesPerFluidCell).toBe(0);
    expect(sim.heatInventory()).toBe(0);
  });

  it('an untempered pot has no wall Nusselt number', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    expect(sim.wallNusselt()).toBeNull();
  });

  it('a parcel outside the grid is skipped by the cell classification and then spills', () => {
    const sim = new Simulation(
      cfgFor('thermal-stratified', (c) => {
        c.duration = 0.1;
      }),
    );
    sim.x[0] = -1;
    sim.y[0] = -1;
    expect(sim.status[0]).toBe(STATUS_IN_POT);
    const d = sim.advance(sim.stableDt());
    expect(sim.status[0]).not.toBe(STATUS_IN_POT);
    expect(Number.isFinite(d.volumeInPot)).toBe(true);
  });

  it('runs without a performance clock (old workers): falls back to Date.now', () => {
    vi.stubGlobal('performance', undefined);
    const sim = new Simulation(cfgFor('tank-rest'));
    const d = sim.advance(sim.stableDt());
    expect(d.time).toBeGreaterThan(0);
  });
});

describe('solver: limits and rare physical states', () => {
  const setStatusOf = (sim: Simulation) =>
    (sim as unknown as { setStatus(p: number, s: number): void }).setStatus.bind(sim);

  it('counts a pressure solve that stops at its iteration limit', () => {
    const sim = new Simulation(
      cfgFor('tank-rest', (c) => {
        c.pressureMaxIterations = 1;
        c.pressureTolerance = 1e-14;
      }),
    );
    const d = sim.advance(3 * sim.stableDt());
    expect(d.pressureFailures).toBeGreaterThan(0);
    expect(d.pressureConverged).toBe(false);
  });

  it('a thermal run skips parcels that already left the pot', () => {
    const sim = new Simulation(cfgFor('thermal-stratified'));
    setStatusOf(sim)(0, STATUS_DISCHARGED);
    const before = sim.heatInventory();
    sim.advance(sim.stableDt());
    expect(sim.status[0]).toBe(STATUS_DISCHARGED);
    expect(Number.isFinite(sim.heatInventory())).toBe(true);
    expect(before).toBeGreaterThan(0);
  });

  it('a parcel at the domain edge spills without thermal bookkeeping when thermal mode is off', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    sim.x[0] = 0;
    sim.y[0] = 0;
    sim.advance(sim.stableDt());
    expect(sim.status[0]).not.toBe(STATUS_IN_POT);
    expect(sim.diagnostics().volumeInPot).toBeLessThan(sim.diagnostics().volumeInitial);
  });

  it('stops recording history and pathlines at their caps', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    const row = sim.history[0] ?? ({} as (typeof sim.history)[number]);
    while (sim.history.length < 6000) sim.history.push(row);
    for (const pl of sim.pathlines) while (pl.points.length < 3000) pl.points.push(0);
    const lengths = sim.pathlines.map((pl) => pl.points.length);
    sim.advance(0.1);
    expect(sim.history).toHaveLength(6000);
    expect(sim.pathlines.map((pl) => pl.points.length)).toEqual(lengths);
  });

  it('reports zero parcels per fluid cell when no cell is fluid', () => {
    const sim = new Simulation(cfgFor('tank-rest'));
    (sim as unknown as { fluidCellCount: number }).fluidCellCount = 0;
    expect(sim.diagnostics().meanParticlesPerFluidCell).toBe(0);
  });

  it('equal wall temperatures give no Nusselt number', () => {
    const sim = new Simulation(
      cfgFor('thermal-cavity', (c) => {
        c.thermal.hotWallTemperature = 300;
        c.thermal.coldWallTemperature = 300;
      }),
    );
    sim.advance(sim.stableDt());
    expect(sim.wallNusselt()).toBeNull();
  });
});
