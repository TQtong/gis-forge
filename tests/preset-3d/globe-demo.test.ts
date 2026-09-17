import { describe, expect, it } from 'vitest';

import { createGlobeDemoMesh } from '../../src/packages/preset-3d/src/globe-demo.ts';

describe('Globe effects demo terrain mesh', () => {
  it('builds the fixed 17x17 terrain grid and four building casters', () => {
    const mesh = createGlobeDemoMesh();

    expect(mesh.vertexCount).toBe(17 * 17 + 4 * 6 * 4);
    expect(mesh.indexCount).toBe(16 * 16 * 6 + 4 * 6 * 6);
    expect(mesh.positions).toHaveLength(mesh.vertexCount * 3);
    expect(mesh.normals).toHaveLength(mesh.vertexCount * 3);
    expect(mesh.uvs).toHaveLength(mesh.vertexCount * 2);
    expect(mesh.indices).toHaveLength(mesh.indexCount);
    expect(mesh.boundingSphere.radius).toBeGreaterThan(9_000);
  });

  it('keeps ECEF positions and transformed normals finite and normalized', () => {
    const mesh = createGlobeDemoMesh();

    for (let i = 0; i < mesh.vertexCount; i++) {
      const p = i * 3;
      const nx = mesh.normals[p]!;
      const ny = mesh.normals[p + 1]!;
      const nz = mesh.normals[p + 2]!;
      expect(Number.isFinite(mesh.positions[p]!)).toBe(true);
      expect(Number.isFinite(mesh.positions[p + 1]!)).toBe(true);
      expect(Number.isFinite(mesh.positions[p + 2]!)).toBe(true);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
    }
  });

  it('keeps terrain UVs in the imagery domain and marks every building vertex', () => {
    const mesh = createGlobeDemoMesh();
    const terrainVertexCount = 17 * 17;

    for (let vertex = 0; vertex < terrainVertexCount; vertex++) {
      expect(mesh.uvs[vertex * 2]).toBeGreaterThanOrEqual(0);
      expect(mesh.uvs[vertex * 2]).toBeLessThanOrEqual(1);
    }
    for (let vertex = terrainVertexCount; vertex < mesh.vertexCount; vertex++) {
      expect(mesh.uvs[vertex * 2]).toBeGreaterThanOrEqual(2);
    }
  });

  it('uses outward-facing winding for terrain and building triangles', () => {
    const mesh = createGlobeDemoMesh();

    for (let i = 0; i < mesh.indexCount; i += 3) {
      const ia = mesh.indices[i]! * 3;
      const ib = mesh.indices[i + 1]! * 3;
      const ic = mesh.indices[i + 2]! * 3;
      const ax = mesh.positions[ia]!, ay = mesh.positions[ia + 1]!, az = mesh.positions[ia + 2]!;
      const ux = mesh.positions[ib]! - ax, uy = mesh.positions[ib + 1]! - ay, uz = mesh.positions[ib + 2]! - az;
      const vx = mesh.positions[ic]! - ax, vy = mesh.positions[ic + 1]! - ay, vz = mesh.positions[ic + 2]! - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const normalX = mesh.normals[ia]!, normalY = mesh.normals[ia + 1]!, normalZ = mesh.normals[ia + 2]!;

      expect(nx * normalX + ny * normalY + nz * normalZ).toBeGreaterThan(0);
    }
  });
});
