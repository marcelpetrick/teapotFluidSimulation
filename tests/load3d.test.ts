// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Marcel Petrick
// @vitest-environment happy-dom
//
// The lazy 3D entry: fetch errors, missing WebGL, and the wiring of the viewer it starts.
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = {
  webgl: true,
  deps: null as null | { pixelRatio: number; createRenderer(): unknown },
  started: 0,
};

vi.mock('three', async (orig) => ({
  ...(await orig<typeof import('three')>()),
  WebGLRenderer: class {
    constructor() {
      if (!state.webgl) throw new Error('no context');
    }
  },
}));
vi.mock('../src/view3d/format', () => ({
  gunzip: async (b: ArrayBuffer) => b,
  decodeRecording: () => ({ frames: 1 }),
}));
vi.mock('../src/view3d/viewer', () => ({
  PourViewer: class {
    constructor(_c: unknown, _r: unknown, _t: unknown, deps: typeof state.deps) {
      state.deps = deps;
    }
    start() {
      state.started++;
    }
  },
}));

const { open3d } = await import('../src/view3d/load');
const theme = { background: '#fff', wall: '#000', layers: ['#a00', '#0a0', '#00a'] } as never;
const ok = { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) };

afterEach(() => {
  vi.unstubAllGlobals();
  state.webgl = true;
});

describe('open3d (lazy 3D entry)', () => {
  it('reports a missing recording with its HTTP status', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    await expect(open3d(document.createElement('canvas'), theme, 'x.bin.gz')).rejects.toThrow(
      'recording not found (404)',
    );
  });

  it('explains a browser without WebGL', async () => {
    vi.stubGlobal('fetch', async () => ok);
    state.webgl = false;
    await expect(open3d(document.createElement('canvas'), theme, 'x.bin.gz')).rejects.toThrow(
      'WebGL is not available in this browser',
    );
  });

  it('starts the viewer with a pixel ratio capped at 2 and defaulting to 1', async () => {
    vi.stubGlobal('fetch', async () => ok);
    vi.stubGlobal('devicePixelRatio', 3);
    await open3d(document.createElement('canvas'), theme, 'x.bin.gz');
    expect(state.deps?.pixelRatio).toBe(2);
    expect(state.deps?.createRenderer()).toBeDefined();
    vi.stubGlobal('devicePixelRatio', 0);
    await open3d(document.createElement('canvas'), theme, 'x.bin.gz');
    expect(state.deps?.pixelRatio).toBe(1);
    expect(state.started).toBe(2);
  });
});
