// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Marcel Petrick
// @vitest-environment happy-dom
//
// The two browser entry points: main.ts (wires browser APIs into the App) and the worker entry
// (forwards messages to SimulationHost and transfers snapshot buffers). Their collaborators are
// replaced, so these tests check only the wiring.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDeps } from '../src/ui/app';

const captured: { deps: AppDeps | null; started: number } = { deps: null, started: 0 };

vi.mock('../src/ui/app', () => ({
  App: class {
    constructor(deps: AppDeps) {
      captured.deps = deps;
    }
    start() {
      captured.started++;
    }
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('main.ts: browser wiring', () => {
  beforeEach(async () => {
    vi.resetModules();
    captured.deps = null;
    vi.stubGlobal(
      'Worker',
      class {
        postMessage() {}
      },
    );
    await import('../src/main');
  });

  function deps(): AppDeps {
    expect(captured.deps).not.toBeNull();
    return captured.deps!;
  }

  it('starts the app and exposes it for debugging', () => {
    expect(captured.started).toBeGreaterThan(0);
    expect((window as unknown as { pourlab: unknown }).pourlab).toBeDefined();
    expect(typeof deps().now()).toBe('number');
  });

  it('downloads a data URL directly and text or blobs through an object URL', () => {
    vi.useFakeTimers();
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(`${this.download}=${this.href}`);
    });
    deps().download('a.png', 'data:image/png;base64,AA==');
    deps().download('b.csv', 'x,y');
    deps().download('c.bin', new Blob(['z']));
    expect(clicks[0]).toBe('a.png=data:image/png;base64,AA==');
    expect(clicks.slice(1)).toEqual(['b.csv=blob:x', 'c.bin=blob:x']);
    expect(create).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('a')).toHaveLength(0);
  });

  it('creates audio from AudioContext, the webkit prefix, or not at all', () => {
    class Ctx {}
    vi.stubGlobal('AudioContext', Ctx);
    expect(deps().audio()).toBeInstanceOf(Ctx);
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', Ctx);
    expect(deps().audio()).toBeInstanceOf(Ctx);
    vi.stubGlobal('webkitAudioContext', undefined);
    expect(deps().audio()).toBeNull();
  });

  it('preferences survive blocked storage', () => {
    deps().prefs.set('k', 'v');
    expect(deps().prefs.get('k')).toBe('v');
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(deps().prefs.get('k')).toBeNull();
    expect(() => deps().prefs.set('k', 'w')).not.toThrow();
  });
});

describe('simulation.worker.ts: message forwarding', () => {
  it('pumps in the background, forwards replies and transfers fresh buffers', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const posted: { msg: { type: string }; transfer: unknown[] }[] = [];
    const scope = {
      onmessage: null as ((e: { data: unknown }) => void) | null,
      postMessage: (msg: { type: string }, transfer: unknown[] = []) => posted.push({ msg, transfer }),
    };
    vi.stubGlobal('self', scope);
    const snap = (temp: boolean) => ({
      positions: new Float32Array(2),
      status: new Uint8Array(1),
      speed: new Float32Array(1),
      temperature: temp ? new Float32Array(1) : null,
    });
    const pumps: number[] = [];
    let running = true;
    vi.doMock('../src/worker/host', () => ({
      SimulationHost: class {
        get running() {
          return running;
        }
        pump(t: number) {
          pumps.push(t);
        }
        handle() {
          return [
            { type: 'ready', snapshot: snap(false) },
            { type: 'frame', snapshot: snap(true), arrows: new Float32Array(2) },
            { type: 'error', message: 'x' },
          ];
        }
      },
    }));
    await import('../src/worker/simulation.worker');
    expect(pumps).toHaveLength(1);
    vi.advanceTimersToNextTimer();
    expect(pumps).toHaveLength(2);
    running = false;
    vi.advanceTimersToNextTimer(); // scheduled while running: immediate
    const idleFrom = Date.now();
    vi.advanceTimersToNextTimer(); // scheduled while idle: 50 ms later
    expect(Date.now() - idleFrom).toBe(50);
    expect(pumps).toHaveLength(4);
    scope.onmessage!({ data: { type: 'frame' } });
    expect(posted.map((p) => [p.msg.type, p.transfer.length])).toEqual([
      ['ready', 3],
      ['frame', 5],
      ['error', 0],
    ]);
    vi.doUnmock('../src/worker/host');
  });
});
