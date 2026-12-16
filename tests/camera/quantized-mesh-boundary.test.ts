import { describe, expect, it } from 'vitest';
import type { QuantizedMeshRaw } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-decoder.ts';
import { QuantizedMeshSampler } from '../../src/packages/layer-cesium-terrain/src/quantized-mesh-sampler.ts';
import { QM_COORD_RANGE as Q } from '../../src/packages/layer-cesium-terrain/src/types.ts';

/**
 * 复用公开 7/208/87 瓦片的四角拓扑和边索引，东西向升高 10000，南北向升高 20000。
 * @param upper 东、北边的实际量化坐标
 * @param lower 西、南边的实际量化坐标
 * @returns 完整矩形量化三角网
 * @example const sampler = new QuantizedMeshSampler(rectangle());
 */
function rectangle(upper = Q - 1, lower = 0): QuantizedMeshRaw {
  return {
    header: {
      centerX: 0, centerY: 0, centerZ: 0, minimumHeight: 0, maximumHeight: Q,
      boundingSphereCenter: [0, 0, 0], boundingSphereRadius: 1, horizonOcclusionPoint: [0, 0, 0],
    },
    vertexCount: 4,
    uArray: new Uint16Array([upper, upper, lower, lower]),
    vArray: new Uint16Array([lower, upper, upper, lower]),
    hArray: new Uint16Array([10000, 30000, 20000, 0]),
    triangleIndices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    westIndices: new Uint16Array([2, 3]), southIndices: new Uint16Array([0, 3]),
    eastIndices: new Uint16Array([0, 1]), northIndices: new Uint16Array([1, 2]),
    octNormals: null, waterMask: null, metadata: null,
  };
}

describe('quantized mesh declared boundary coverage', () => {
  it('extends only the final quantum on the east, north and their shared corner', () => {
    const raw = rectangle();
    const sampler = new QuantizedMeshSampler(raw);
    const end = (Q - 1) / Q;
    expect(sampler.sample(1, 0.5)).toBe(sampler.sample(end, 0.5));
    expect(sampler.sample(0.5, 1)).toBe(sampler.sample(0.5, end));
    expect(sampler.sample(1, 1)).toBe(sampler.sample(end, end));
    expect(sampler.sample(1 - 0.25 / Q, 0.25)).toBe(sampler.sample(end, 0.25));
    expect(sampler.sample(0, 0)).toBe(0);

    // 与探针使用相同网格。内点在原始坐标系中插值，全图缩放会改变精确值。
    let missing = 0;
    for (let j = 0; j <= 128; j++) for (let i = 0; i <= 128; i++) {
      if (sampler.sample(i / 128, j / 128) === null) missing++;
    }
    expect(missing).toBe(0);
    expect(sampler.sample(0.125, 0.125)).toBeCloseTo(3750 * Q / (Q - 1), 8);
    expect(raw.uArray[0]).toBe(Q - 1);
    expect(raw.vArray[1]).toBe(Q - 1);
  });

  it('respects the opposite edges, exact full-range vertices and TMS orientation', () => {
    const inset = new QuantizedMeshSampler(rectangle(Q, 1));
    expect(inset.sample(0, 0)).toBe(0);
    expect(inset.sample(0.25, 0)).toBeCloseTo(10000 * (Q / 4 - 1) / (Q - 1), 8);
    expect(inset.sample(0, 0.25)).toBeCloseTo(20000 * (Q / 4 - 1) / (Q - 1), 8);
    const full = new QuantizedMeshSampler(rectangle(Q));
    expect(full.sample(1, 0)).toBe(10000);
    expect(full.sample(1, 0)).not.toBe(full.sample((Q - 1) / Q, 0));
  });

  it('rejects undeclared edges, larger gaps and missing triangles', () => {
    const raw = rectangle();
    const absent = new QuantizedMeshSampler({ ...raw, eastIndices: new Uint16Array() });
    expect(absent.sample(1, 0.25)).toBeNull();
    expect(absent.sample(1, 1)).toBeNull();
    const invalid = new QuantizedMeshSampler({ ...raw, eastIndices: new Uint32Array([0, 99]) });
    expect(invalid.sample(1, 0.25)).toBeNull();
    const gap = new QuantizedMeshSampler(rectangle(Q - 2));
    expect(gap.sample(1, 0.25)).toBeNull();
    const hole = new QuantizedMeshSampler({ ...raw, triangleIndices: new Uint16Array([0, 2, 3]) });
    expect(hole.sample(0.8, 0.8)).toBeNull();
    expect(hole.sample(1, 0.5)).toBeNull();
  });

  it('does not extrapolate a triangle supported by an undeclared edge midpoint', () => {
    // 东边增加一个真实中点，但索引里仅声明两个端点。中点的原三角形仍可采样。
    const end = Q - 1;
    const split = {
      ...rectangle(), vertexCount: 5,
      uArray: new Uint16Array([end, end, 0, 0, end]),
      vArray: new Uint16Array([0, end, end, 0, end / 2]),
      hArray: new Uint16Array([10000, 30000, 20000, 0, 20000]),
      triangleIndices: new Uint16Array([0, 4, 3, 4, 1, 2, 4, 2, 3]),
    };
    const missing = new QuantizedMeshSampler(split);
    expect(missing.sample(end / Q, 0.25)).not.toBeNull();
    expect(missing.sample(1, 0.25)).toBeNull();
    const declared = new QuantizedMeshSampler({ ...split, eastIndices: new Uint32Array([0, 4, 1]) });
    expect(declared.sample(1, 0.25)).toBe(missing.sample(end / Q, 0.25));
  });

  it('returns no data for non-finite or out-of-range coordinates', () => {
    const sampler = new QuantizedMeshSampler(rectangle());
    for (const bad of [NaN, -Infinity, Infinity, -1 / Q, 1 + 1 / Q]) {
      expect(sampler.sample(bad, 0.5)).toBeNull();
      expect(sampler.sample(0.5, bad)).toBeNull();
    }
  });
});
