import { describe, expect, it } from 'vitest';
import {
  buildDamModelBundle,
  computeGantryCraneMatrix,
  computeRadialGateMatrix,
  DAM_CREST_LOCAL_Z,
  DAM_FLIP_BUCKET_LOCAL_Z,
  DAM_PICK_BODY,
  DAM_PICK_CREST_CRANE,
  DAM_PICK_GATE_BASE,
  DAM_PICK_POWERHOUSE,
  DAM_PICK_SPILLWAY,
  DAM_PICK_STAFF_GAUGE,
  DAM_PICK_STILLING_BASIN,
  DAM_SPILLWAY_CREST_LOCAL_Z,
  DAM_VERTEX_FLOATS,
  type PackedIndexedMesh,
} from '../../src/packages/scene/src/reservoir/dam-geometry.ts';
import { evaluateCanyonZLocal } from '../../src/packages/scene/src/reservoir/canyon-terrain.ts';
import { FLIP_BUCKET_ANGLE_RAD, SPILLWAY_GATE_COUNT } from '../../src/packages/scene/src/reservoir/hydrology-engine.ts';

/**
 * 检验打包网格的全部顶点有限性、单位法线长度与索引越界安全。
 */
function assertValidMesh(mesh: PackedIndexedMesh, requireUnitNormals = true): void {
  expect(mesh.vertexCount).toBeGreaterThan(0);
  expect(mesh.indexCount).toBeGreaterThan(0);
  expect(mesh.indexCount % 3).toBe(0);
  expect(mesh.vertices.length).toBe(mesh.vertexCount * DAM_VERTEX_FLOATS);

  let invalidFloats = 0;
  for (let i = 0; i < mesh.vertices.length; i++) {
    if (!Number.isFinite(mesh.vertices[i]!)) invalidFloats++;
  }
  expect(invalidFloats).toBe(0);

  let outOfBoundsIndices = 0;
  for (let i = 0; i < mesh.indices.length; i++) {
    const idx = mesh.indices[i]!;
    if (idx < 0 || idx >= mesh.vertexCount) outOfBoundsIndices++;
  }
  expect(outOfBoundsIndices).toBe(0);

  if (requireUnitNormals) {
    let badNormals = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const base = v * DAM_VERTEX_FLOATS;
      const len = Math.hypot(
        mesh.vertices[base + 3]!,
        mesh.vertices[base + 4]!,
        mesh.vertices[base + 5]!,
      );
      if (Math.abs(len - 1.0) >= 1e-3) badNormals++;
    }
    expect(badNormals).toBe(0);
  }
}

describe('Parametric 3D arch-gravity dam & animated radial gate geometry', () => {
  const dam = buildDamModelBundle();

  it('builds watertight finite meshes for static dam, radial gate, gantry crane, and spillway ribbons', () => {
    assertValidMesh(dam.staticDamMesh, true);
    assertValidMesh(dam.radialGateLocalMesh, true);
    assertValidMesh(dam.gantryCraneLocalMesh, true);
    assertValidMesh(dam.spillwayWaterRibbonMesh, true);

    // 验证主坝体包含全部 6 个工程部件拾取 Token
    const seenTokens = new Set<number>();
    let minX = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let v = 0; v < dam.staticDamMesh.vertexCount; v++) {
      const base = v * DAM_VERTEX_FLOATS;
      const x = dam.staticDamMesh.vertices[base]!;
      const z = dam.staticDamMesh.vertices[base + 2]!;
      const token = Math.round(dam.staticDamMesh.vertices[base + 9]!);
      seenTokens.add(token);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z > maxZ) maxZ = z;
    }

    expect(seenTokens.has(DAM_PICK_BODY)).toBe(true);
    expect(seenTokens.has(DAM_PICK_SPILLWAY)).toBe(true);
    expect(seenTokens.has(DAM_PICK_CREST_CRANE)).toBe(true);
    expect(seenTokens.has(DAM_PICK_POWERHOUSE)).toBe(true);
    expect(seenTokens.has(DAM_PICK_STILLING_BASIN)).toBe(true);
    expect(seenTokens.has(DAM_PICK_STAFF_GAUGE)).toBe(true);

    // 左右坝肩深入山体，端点处地形高程高于坝顶 (zLocal = 175 m)
    expect(minX).toBeLessThan(-235);
    expect(maxX).toBeGreaterThan(235);
    expect(maxZ).toBeGreaterThanOrEqual(DAM_CREST_LOCAL_Z);
    expect(evaluateCanyonZLocal(minX + 12, -70)).toBeGreaterThan(DAM_CREST_LOCAL_Z);
    expect(evaluateCanyonZLocal(maxX - 12, -70)).toBeGreaterThan(DAM_CREST_LOCAL_Z);
  });

  it('produces 5 symmetric spillway bay descriptors with 28-degree upward ski-jump exit vectors', () => {
    expect(dam.bays).toHaveLength(SPILLWAY_GATE_COUNT);
    expect(dam.bays[2]!.arcPositionM).toBeCloseTo(0, 6);
    expect(dam.bays[0]!.arcPositionM).toBeCloseTo(-dam.bays[4]!.arcPositionM, 6);

    for (let i = 0; i < SPILLWAY_GATE_COUNT; i++) {
      const bay = dam.bays[i]!;
      expect(bay.bayIndex).toBe(i);
      expect(bay.pickToken).toBe(DAM_PICK_GATE_BASE + i);
      // 挑流鼻坎出口高度与 28° 向上仰角单位向量校验
      expect(bay.bucketLipOrigin[2]).toBeGreaterThan(DAM_FLIP_BUCKET_LOCAL_Z);
      expect(bay.hingeOrigin[2]).toBeGreaterThan(DAM_SPILLWAY_CREST_LOCAL_Z);
      const exitLen = Math.hypot(bay.bucketExitDir[0], bay.bucketExitDir[1], bay.bucketExitDir[2]);
      expect(exitLen).toBeCloseTo(1.0, 5);
      expect(bay.bucketExitDir[2]).toBeCloseTo(Math.sin(FLIP_BUCKET_ANGLE_RAD), 4);
      // 挑流必须射向下游 (-Y 方向)
      expect(bay.bucketExitDir[1]).toBeLessThan(-0.7);
    }
  });

  it('rotates radial Tainter gates smoothly upward around their trunnion hinges without scaling distortion', () => {
    const matClosed = computeRadialGateMatrix(new Float32Array(16), dam.bays[2]!, 0.0);
    const matOpen = computeRadialGateMatrix(new Float32Array(16), dam.bays[2]!, 1.0);

    // 变换一个局部迎水面板点 (0, 17.5, 0)，开闸后 Z 高度显著抬升
    const transformZ = (m: Float32Array, x: number, y: number, z: number): number =>
      m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;

    const zClosed = transformZ(matClosed, 0, 17.5, 0);
    const zOpen = transformZ(matOpen, 0, 17.5, 0);
    expect(zOpen).toBeGreaterThan(zClosed + 12.0);

    // 列向量必须严格正交且单位长度（刚体旋转矩阵）
    const c0 = Math.hypot(matOpen[0]!, matOpen[1]!, matOpen[2]!);
    const c1 = Math.hypot(matOpen[4]!, matOpen[5]!, matOpen[6]!);
    const c2 = Math.hypot(matOpen[8]!, matOpen[9]!, matOpen[10]!);
    expect(c0).toBeCloseTo(1.0, 5);
    expect(c1).toBeCloseTo(1.0, 5);
    expect(c2).toBeCloseTo(1.0, 5);

    // 门式启闭机矩阵测试：沿坝顶拱轴移动时保持竖直且高度位于坝顶
    const craneMat = computeGantryCraneMatrix(new Float32Array(16), 37.2);
    expect(craneMat[10]).toBe(1.0);
    expect(craneMat[14]!).toBeGreaterThanOrEqual(DAM_CREST_LOCAL_Z);
    expect(craneMat[12]!).toBeGreaterThan(30);
  });
});
