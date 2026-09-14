/** GPU-ready instanced star rendering in the shared linear celestial background. */
import type { GlobeCelestialState } from '../../../core/src/geo/celestial.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import type { GPUUploader } from '../l1/uploader.ts';
import type { BufferHandle } from '../l1/buffer-pool.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import { CELESTIAL_PHOTOMETRIC_NORMALIZATION } from './globe-celestial-radiometry.ts';

/** Mat4, padded mat3 and viewport/flux vec4. */
export const GLOBE_STAR_UNIFORM_BYTES = 128;
/** Reference zero-magnitude photometry: cd/m² per arcsec², converted to flux and normalized. */
const ZERO_MAGNITUDE_FLUX = 10.8e4 / 4.25e10 * 1000 / CELESTIAL_PHOTOMETRIC_NORMALIZATION;

/** Describe asynchronous native star compilation. @returns Assembled instanced additive pipeline. @stability internal @example cache.getOrCreateAsync(createGlobeStarDescriptor()); */
export function createGlobeStarDescriptor(): PipelineDescriptor {
  return { shaderVariant: { template: 'globe-stars', projection: 'globe-stars', geometry: 'globe-stars', style: 'globe-stars', features: [] },
    topology: 'triangle-list', cullMode: 'none', depthFormat: null, depthCompare: 'always', depthWriteEnabled: false,
    colorFormat: 'rgba16float', sampleCount: 1,
    blendState: { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } },
    vertexBuffers: [{ arrayStride: 16, stepMode: 'instance', attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'unorm8x4' },
    ] }], bindGroupLayouts: [
      { entries: [{ binding: 0, visibility: 2, buffer: { type: 'uniform' } }] },
      { entries: [{ binding: 0, visibility: 3, buffer: { type: 'uniform' } }] },
    ] };
}

/** Pack the dated orientation and physical pixel solid angle without allocating frame data.
 * @param out Reused 32-float block. @param vp RTE view-projection. @param celestial Shared dated state.
 * @param width Physical target width. @param height Physical target height.
 * @returns The same output. @stability internal @example writeGlobeStarUniforms(out,vp,state,1024,720);
 */
export function writeGlobeStarUniforms(out: Float32Array, vp: ArrayLike<number>, celestial: GlobeCelestialState,
  width: number, height: number): Float32Array {
  if (out.length < 32 || vp.length !== 16 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Invalid star camera or viewport.');
  for (let i = 0; i < 16; i++) if (!Number.isFinite(vp[i])) throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Nonfinite star camera.');
  if (celestial.eciToECEF.length !== 9 || !celestial.eciToECEF.every(Number.isFinite))
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Nonfinite star orientation.');
  // Row norms recover projection scales from VP without assuming camera bearing or roll.
  const px = Math.hypot(vp[0]!,vp[4]!,vp[8]!), py = Math.hypot(vp[1]!,vp[5]!,vp[9]!);
  const flux = ZERO_MAGNITUDE_FLUX * width * height * px * py / 4;
  if (!Number.isFinite(flux) || flux <= 0) throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Invalid star projection scale.');
  for (let i = 0; i < 16; i++) out[i] = vp[i]!;
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 3; row++) out[16+column*4+row] = celestial.eciToECEF[column*3+row]!;
    out[19+column*4] = 0;
  }
  out[28] = width; out[29] = height; out[30] = flux; out[31] = 0; return out;
}

/** Encode a catalog with scope-owned L1 buffers; the L3 owner fences and releases their lifetime. @stability internal @example new GlobeStarRenderer(device,pipeline,uploader,vertices,sky); */
export class GlobeStarRenderer {
  /** Borrowed compiled pipeline. */ private readonly pipeline: GPURenderPipeline;
  /** Scope-owned upload service. */ private readonly uploader: GPUUploader;
  /** Reused layer uniform data. */ private readonly data = new Float32Array(32);
  /** Catalog vertex allocation. */ private readonly vertices: BufferHandle;
  /** Layer uniform allocation. */ private readonly uniforms: BufferHandle;
  /** Immutable camera/celestial and layer bindings. */ private readonly groups: readonly GPUBindGroup[];
  /** Actual catalog instances. */ readonly count: number;
  /** @param device Borrowed device. @param pipeline Ready pipeline. @param uploader Scope-owned L1 service. @param bytes Validated GPU-ready vertices. @param sky Borrowed shared sky block. @example new GlobeStarRenderer(device,pipeline,uploader,bytes,sky); */
  constructor(device: GPUDevice, pipeline: GPURenderPipeline, uploader: GPUUploader,
    bytes: Uint8Array, sky: BufferHandle) {
    this.pipeline = pipeline; this.uploader = uploader;
    if (bytes.byteLength === 0 || bytes.byteLength % 16 !== 0) throw new GeoForgeError(GeoForgeErrorCode.EFFECT_ASSET_LOAD_FAILED, 'Invalid star vertex stride.');
    this.count = bytes.byteLength / 16;
    this.vertices = uploader.uploadBuffer(bytes, GPUBufferUsage.VERTEX, 'Globe3D:star-catalog');
    this.uniforms = uploader.uploadBuffer(this.data, GPUBufferUsage.UNIFORM, 'Globe3D:star-uniforms');
    this.groups = [sky,this.uniforms].map((handle,index) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(index),
      entries: [{ binding: 0, resource: { buffer: handle.buffer } }], label: `Globe3D:star-group-${index}` }));
  }
  /** Draw after the celestial sky and before opaque Earth lighting. @param pass HDR pass. @param vp RTE camera VP. @param celestial Dated state. @param width Physical width. @param height Physical height. @returns No value. @stability internal @example stars.render(pass,vp,state,1024,720); */
  render(pass: GPURenderPassEncoder, vp: ArrayLike<number>, celestial: GlobeCelestialState, width: number, height: number): void {
    this.uploader.writeUniform(this.uniforms, writeGlobeStarUniforms(this.data,vp,celestial,width,height));
    pass.setPipeline(this.pipeline); pass.setBindGroup(0,this.groups[0]!); pass.setBindGroup(1,this.groups[1]!);
    pass.setVertexBuffer(0,this.vertices.buffer); pass.draw(6,this.count);
  }
}
