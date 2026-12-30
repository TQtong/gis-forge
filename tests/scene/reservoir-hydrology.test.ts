import { describe, expect, it } from 'vitest';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';
import {
  buildCanyonTerrainData,
  CANYON_HALF_EXTENT_M,
  CANYON_VERTEX_FLOATS,
  createCanyonElevationSampler,
  DAM_HALF_SPAN_M,
  damAxisY,
  ELEV_DAM_CREST_M,
  ELEV_DEAD_LEVEL_M,
  ELEV_NORMAL_POOL_M,
  ELEV_RIVERBED_M,
  ELEV_SPILLWAY_CREST_M,
  ELEV_TAILWATER_BASE_M,
  evaluateCanyonZLocal,
  geodeticToSiteLocal,
  RESERVOIR_BASE_DATUM_M,
  RESERVOIR_SITE_ORIGIN,
  sampleTerrainZLocal,
  siteLocalToGeodetic,
} from '../../src/packages/scene/src/reservoir/canyon-terrain.ts';
import {
  buildBasinRatingCurve,
  classifyRainGrade,
  computeFlipBucketExitSpeed,
  computeSpillwayGateDischarge,
  evaluateRatingCurve,
  HydrologyEngine,
  invertRatingCurveVolume,
} from '../../src/packages/scene/src/reservoir/hydrology-engine.ts';

describe('Canyon terrain bathymetry & D8 flow accumulation', () => {
  const terrain = buildCanyonTerrainData(128);

  it('rejects invalid grid resolutions with GeoForgeError', () => {
    expect(() => buildCanyonTerrainData(8)).toThrow(GeoForgeError);
    expect(() => buildCanyonTerrainData(2048)).toThrow(GeoForgeError);
    expect(() => buildCanyonTerrainData(64.5)).toThrow(GeoForgeError);
  });

  it('feathers outer rim cleanly to zLocal = 0 while embedding both dam abutments deep into canyon cliffs', () => {
    // 四个外边界角点与边中点必须平滑归零，确保与 MapFull 全球地球无缝拼接
    expect(evaluateCanyonZLocal(CANYON_HALF_EXTENT_M, 0)).toBe(0);
    expect(evaluateCanyonZLocal(-CANYON_HALF_EXTENT_M, 0)).toBe(0);
    expect(evaluateCanyonZLocal(0, CANYON_HALF_EXTENT_M)).toBe(0);
    expect(evaluateCanyonZLocal(0, -CANYON_HALF_EXTENT_M)).toBe(0);

    // 河床中心位于约 zLocal = 30 m（对应海拔 430 m），远高于地球椭球基准 0 m
    const bedZ = evaluateCanyonZLocal(0, 0);
    expect(bedZ).toBeGreaterThanOrEqual(28);
    expect(bedZ).toBeLessThanOrEqual(36);

    // 左右坝肩在 ±225 m 处岩体高程必须显著高于坝顶 (zLocal = 175 m)，确保零悬空零缝隙
    const damTopLocalZ = ELEV_DAM_CREST_M - RESERVOIR_BASE_DATUM_M;
    const leftAbutmentZ = evaluateCanyonZLocal(-225, damAxisY(-225));
    const rightAbutmentZ = evaluateCanyonZLocal(225, damAxisY(225));
    expect(leftAbutmentZ).toBeGreaterThan(damTopLocalZ + 10);
    expect(rightAbutmentZ).toBeGreaterThan(damTopLocalZ + 10);
    expect(Math.abs(damAxisY(0))).toBeLessThan(1e-6);
    expect(damAxisY(DAM_HALF_SPAN_M)).toBeLessThan(0);
  });

  it('produces finite vertices, unit outward normals, valid D8 channels, and both basin masks', () => {
    let upstreamCount = 0;
    let downstreamCount = 0;
    let strongGullyCount = 0;
    let invalidNormals = 0;
    let invalidFlows = 0;

    for (let i = 0; i < terrain.zLocalGrid.length; i++) {
      const base = i * CANYON_VERTEX_FLOATS;
      const nx = terrain.vertices[base + 3]!;
      const ny = terrain.vertices[base + 4]!;
      const nz = terrain.vertices[base + 5]!;
      const normLen = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(normLen) || Math.abs(normLen - 1.0) >= 1e-4 || nz <= 0) {
        invalidNormals++;
      }

      const flow = terrain.d8FlowGrid[i]!;
      if (!Number.isFinite(flow) || flow < 0 || flow > 1) invalidFlows++;
      if (flow > 0.35) strongGullyCount++;

      const mask = terrain.basinMaskGrid[i]!;
      if (mask > 0.5) upstreamCount++;
      if (mask < -0.5) downstreamCount++;
    }

    expect(invalidNormals).toBe(0);
    expect(invalidFlows).toBe(0);

    expect(upstreamCount).toBeGreaterThan(1000);
    expect(downstreamCount).toBeGreaterThan(500);
    expect(strongGullyCount).toBeGreaterThan(100);
    expect(terrain.gpuHeightfieldVec4.length).toBe(terrain.zLocalGrid.length * 4);
    expect(terrain.indices.length).toBe((terrain.resolution - 1) * (terrain.resolution - 1) * 6);
  });

  it('round-trips local ENU <-> WGS84 geodetic coordinates and handles elevation sampler boundaries', () => {
    const [lon0, lat0] = siteLocalToGeodetic(0, 0);
    expect(lon0).toBeCloseTo(RESERVOIR_SITE_ORIGIN[0], 10);
    expect(lat0).toBeCloseTo(RESERVOIR_SITE_ORIGIN[1], 10);

    const [lon1, lat1] = siteLocalToGeodetic(640.5, -912.25);
    const [x1, y1] = geodeticToSiteLocal(lon1, lat1);
    expect(x1).toBeCloseTo(640.5, 6);
    expect(y1).toBeCloseTo(-912.25, 6);

    const sampler = createCanyonElevationSampler(terrain);
    const zCenter = sampler(RESERVOIR_SITE_ORIGIN[0], RESERVOIR_SITE_ORIGIN[1]);
    expect(zCenter).not.toBeNull();
    expect(zCenter!).toBeCloseTo(sampleTerrainZLocal(terrain, 0, 0)!, 4);
    expect(sampler(RESERVOIR_SITE_ORIGIN[0] + 1.0, RESERVOIR_SITE_ORIGIN[1])).toBeNull();
    expect(sampler(Number.NaN, RESERVOIR_SITE_ORIGIN[1])).toBeNull();
  });
});

describe('HydrologyEngine & hydraulic mass conservation', () => {
  const terrain = buildCanyonTerrainData(128);

  it('builds strictly monotonic V(H) / A(H) rating curve with accurate inverse lookup', () => {
    const curve = buildBasinRatingCurve(terrain);
    expect(curve.minElevationM).toBe(ELEV_RIVERBED_M);
    expect(curve.maxElevationM).toBe(ELEV_DAM_CREST_M);

    for (let i = 1; i < curve.volumesM3.length; i++) {
      expect(curve.volumesM3[i]!).toBeGreaterThanOrEqual(curve.volumesM3[i - 1]!);
      expect(curve.areasM2[i]!).toBeGreaterThanOrEqual(curve.areasM2[i - 1]!);
    }

    const normal = evaluateRatingCurve(curve, ELEV_NORMAL_POOL_M);
    expect(normal.volumeM3).toBeGreaterThan(5_000_000);
    expect(normal.areaM2).toBeGreaterThan(200_000);

    for (const testH of [475, 505.4, 518, 535.75, 555, 567.2]) {
      const { volumeM3 } = evaluateRatingCurve(curve, testH);
      const recovered = invertRatingCurveVolume(curve, volumeM3);
      expect(Math.abs(recovered - testH)).toBeLessThan(1e-5);
    }
  });

  it('computes realistic weir/orifice spillway discharge and flip-bucket velocity', () => {
    // 水位低于 518 m 堰顶或闸门关闭时严格断流
    expect(computeSpillwayGateDischarge(510, 1.0)).toBe(0);
    expect(computeSpillwayGateDischarge(518, 1.0)).toBe(0);
    expect(computeSpillwayGateDischarge(550, 0.0)).toBe(0);
    expect(computeSpillwayGateDischarge(Number.NaN, 0.5)).toBe(0);

    // 同水位下开度越大流量越大，且由孔流平滑过渡至自由溢流
    const q20 = computeSpillwayGateDischarge(548, 0.2);
    const q50 = computeSpillwayGateDischarge(548, 0.5);
    const q100 = computeSpillwayGateDischarge(548, 1.0);
    expect(q20).toBeGreaterThan(0);
    expect(q50).toBeGreaterThan(q20);
    expect(q100).toBeGreaterThanOrEqual(q50);

    // 水头越高流量越大、挑流鼻坎出射速度越快
    const qLowHead = computeSpillwayGateDischarge(525, 1.0);
    const qHighHead = computeSpillwayGateDischarge(560, 1.0);
    expect(qHighHead).toBeGreaterThan(qLowHead * 4);

    const vLow = computeFlipBucketExitSpeed(525, qLowHead * 5);
    const vHigh = computeFlipBucketExitSpeed(560, qHighHead * 5);
    expect(vHigh).toBeGreaterThan(vLow);
    expect(computeFlipBucketExitSpeed(550, 0)).toBe(0);

    expect(classifyRainGrade(0)).toBe('晴朗无雨');
    expect(classifyRainGrade(5)).toBe('小雨');
    expect(classifyRainGrade(18)).toBe('中雨');
    expect(classifyRainGrade(40)).toBe('大雨');
    expect(classifyRainGrade(90)).toBe('暴雨');
    expect(classifyRainGrade(150)).toBe('特大暴雨');
  });

  it('enforces zero-rain zero-impoundment invariant and exact step mass conservation', () => {
    const engine = new HydrologyEngine(terrain, {
      initialLevelM: 530,
      initialPreset: 'clear-calm',
      hydroTimeScale: 60,
    });
    engine.clearRunoffStorageForTest();

    const startSnap = engine.getTelemetry();
    for (let i = 0; i < 60; i++) {
      engine.step(0.05);
    }
    const drySnap = engine.getTelemetry();
    expect(drySnap.totalInflowM3s).toBe(0);
    expect(drySnap.totalOutflowM3s).toBe(0);
    expect(drySnap.reservoirLevelM).toBeCloseTo(startSnap.reservoirLevelM, 8);
    expect(drySnap.storageM3).toBeCloseTo(startSnap.storageM3, 6);

    // 开启降雨与部分泄洪，检验单步严格质量守恒 ΔV = (Q_in - Q_out) * dtHydro
    engine.setRainIntensity(120);
    engine.setGateOpening(2, 0.5);
    // 先预热 5 步使闸门打开且产生非零入流/出流
    for (let i = 0; i < 5; i++) engine.step(0.05);

    const before = engine.getTelemetry();
    const dtVis = 0.05;
    const after = engine.step(dtVis);
    const dtHydro = dtVis * after.hydroTimeScale;
    const expectedDeltaV = (after.totalInflowM3s - after.totalOutflowM3s) * dtHydro;
    expect(after.storageM3 - before.storageM3).toBeCloseTo(expectedDeltaV, 1);
  });

  it('raises reservoir level solely via rainfall runoff and exhibits realistic lagged storm hydrograph', () => {
    const engine = new HydrologyEngine(terrain, {
      initialLevelM: 516,
      initialPreset: 'rain-impound',
      hydroTimeScale: 180,
    });
    engine.resetSimulation('rain-impound');
    const t0 = engine.getTelemetry();
    expect(t0.rainIntensityMmH).toBeGreaterThan(100);
    expect(t0.gateTargetOpenings.every((g) => g === 0)).toBe(true);

    // 模拟 15 秒真实降雨过程（水文时间约 45 分钟）
    for (let i = 0; i < 300; i++) {
      engine.step(0.05);
    }
    const tStorm = engine.getTelemetry();
    expect(tStorm.reservoirLevelM).toBeGreaterThan(t0.reservoirLevelM + 5.0);
    expect(tStorm.terrainWetness01).toBeGreaterThan(0.8);
    expect(tStorm.slopeRunoffInflowM3s).toBeGreaterThan(500);
    expect(tStorm.directRainInflowM3s).toBeGreaterThan(0);

    // 停雨后：库面直接降雨瞬间归零，但山坡 Nash 汇流余水仍短暂持续汇入后逐步衰减
    engine.setRainIntensity(0);
    const tAfterStop1 = engine.step(0.05);
    expect(tAfterStop1.directRainInflowM3s).toBe(0);
    expect(tAfterStop1.slopeRunoffInflowM3s).toBeGreaterThan(100);

    for (let i = 0; i < 600; i++) {
      engine.step(0.05);
    }
    const tLater = engine.getTelemetry();
    expect(tLater.slopeRunoffInflowM3s).toBeLessThan(tAfterStop1.slopeRunoffInflowM3s * 0.2);
  });

  it('lowers water level, swells downstream tailwater, and leaves wet drawdown rock mark during spillway discharge', () => {
    const engine = new HydrologyEngine(terrain, {
      initialLevelM: 554,
      initialPreset: 'flood-discharge',
      hydroTimeScale: 180,
    });
    engine.resetSimulation('flood-discharge');
    const start = engine.getTelemetry();
    expect(start.spillwayOutflowM3s).toBeGreaterThan(2000);
    expect(start.flipBucketExitSpeedMS).toBeGreaterThan(15);

    for (let i = 0; i < 260; i++) {
      engine.step(0.05);
    }
    const after = engine.getTelemetry();
    expect(after.reservoirLevelM).toBeLessThan(start.reservoirLevelM - 8.0);
    expect(after.reservoirLevelM).toBeGreaterThanOrEqual(ELEV_DEAD_LEVEL_M);
    expect(after.tailwaterLevelM).toBeGreaterThan(ELEV_TAILWATER_BASE_M + 3.0);
    expect(after.highWaterMarkM).toBeGreaterThan(after.reservoirLevelM + 5.0);
    expect(after.drawdownWetness01).toBeGreaterThan(0.5);
    expect(after.hydropowerMW).toBeGreaterThan(50);
    expect(after.history.length).toBeGreaterThan(5);
  });

  it('validates gate index bounds and stays safe under NaN / zero / huge dt inputs', () => {
    const engine = new HydrologyEngine(terrain);
    expect(() => engine.setGateOpening(-1, 0.5)).toThrow(GeoForgeError);
    expect(() => engine.setGateOpening(5, 0.5)).toThrow(GeoForgeError);

    const before = engine.getTelemetry();
    const sNan = engine.step(Number.NaN);
    expect(sNan.reservoirLevelM).toBe(before.reservoirLevelM);
    const sZero = engine.step(0);
    expect(sZero.reservoirLevelM).toBe(before.reservoirLevelM);
    // 极大 dt 被安全钳位在 0.1 s 内，不会引发数值发散
    const sClamp = engine.step(1000);
    expect(Number.isFinite(sClamp.reservoirLevelM)).toBe(true);
    expect(sClamp.reservoirLevelM).toBeLessThanOrEqual(ELEV_DAM_CREST_M);
    expect(sClamp.reservoirLevelM).toBeGreaterThanOrEqual(ELEV_DEAD_LEVEL_M);
    expect(sClamp.reservoirLevelM - before.reservoirLevelM).toBeLessThan(5.0);
  });
});
