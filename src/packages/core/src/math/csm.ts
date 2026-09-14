/** Finite reversed-depth cascade fitting in column-major Float64 coordinates. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { assertClipDistances } from './depth.ts';

/** Clip and stabilization information for the inverse camera projection. */
export interface CascadeProjection {
  /** Positive near distance of the full camera frustum, in metres. */
  readonly near: number;
  /** Finite far distance of the full camera frustum, in metres. */
  readonly far: number;
  /** True for reversed orthographic input; false by default. */
  readonly orthographic?: boolean;
  /** Shadow resolution for stable square fitting and texel snapping; omitted disables snapping. */
  readonly resolution?: number;
  /** Extra light-axis coverage on both sides, in metres; zero by default. */
  readonly depthPadding?: number;
}

/**
 * Write a reversed orthographic light VP enclosing one camera-frustum slice.
 * @param out Sixteen-element Float64 output; validated before any matrix writes.
 * @param inverseVP Full camera inverse VP in the same ECEF/RTE space as the casters.
 * @param sliceNear Positive start distance of this cascade.
 * @param sliceFar End distance, greater than sliceNear and inside the camera frustum.
 * @param lightDirection Nonzero finite world direction pointing towards the light source.
 * @param camera Full finite camera clip distances and optional stabilization.
 * @param offset Output element offset in a packed matrix array; zero by default.
 * @returns The supplied output matrix, column-major, near-light depth one and far-light zero.
 * @example writeCascadeLightVP(out, inverseVP, 1, 100, [0,0,1], {near:1,far:1000});
 * @stability stable
 */
export function writeCascadeLightVP(
  out: Float64Array, inverseVP: ArrayLike<number>, sliceNear: number, sliceFar: number,
  lightDirection: ArrayLike<number>, camera: CascadeProjection, offset=0,
): Float64Array {
  assertClipDistances(camera.near,camera.far);
  assertClipDistances(sliceNear,sliceFar);
  const resolution=camera.resolution ?? 0, padding=camera.depthPadding ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || out.length < offset+16 || !inverseVP || inverseVP.length < 16 || !lightDirection || lightDirection.length < 3
    || sliceNear < camera.near || sliceFar > camera.far || !Number.isSafeInteger(resolution)
    || (resolution !== 0 && resolution < 4) || !Number.isFinite(padding) || padding < 0
    || (camera.orthographic !== undefined && typeof camera.orthographic !== 'boolean')) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Invalid cascade fitting input.');
  }
  for(let i=0;i<16;i++) if(!Number.isFinite(inverseVP[i])) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade inverse VP must be finite.');
  }
  const lightLength=Math.hypot(lightDirection[0],lightDirection[1],lightDirection[2]);
  if (!(lightLength > 0) || !Number.isFinite(lightLength)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade light direction must be finite and nonzero.');
  }
  // The light-space Z axis points towards the source: increasing dot(world,Z) must increase depth.
  const zx=lightDirection[0]/lightLength, zy=lightDirection[1]/lightLength, zz=lightDirection[2]/lightLength;
  const useX=Math.abs(zy)>0.99;
  let rx=useX?0:zz, ry=useX?-zz:0, rz=useX?zy:-zx;
  const rLength=Math.hypot(rx,ry,rz); rx/=rLength; ry/=rLength; rz/=rLength;
  const ux=zy*rz-zz*ry, uy=zz*rx-zx*rz, uz=zx*ry-zy*rx;
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  let centerX=0,centerY=0,centerZ=0, radius=0;
  // Two passes avoid allocating corner arrays: first find center/bounds, then the stable sphere radius.
  for(let iteration=0;iteration<(resolution?2:1);iteration++) {
    for(let corner=0;corner<8;corner++) {
      const x=(corner&1)?1:-1, y=(corner&2)?1:-1;
      const distance=(corner&4)?sliceFar:sliceNear;
      const ratio=camera.near/camera.far;
      const d=camera.orthographic ? (camera.far-distance)/(camera.far-camera.near)
        : (camera.near/distance-ratio)/(1-ratio);
      const w=inverseVP[3]*x+inverseVP[7]*y+inverseVP[11]*d+inverseVP[15];
      const px=(inverseVP[0]*x+inverseVP[4]*y+inverseVP[8]*d+inverseVP[12])/w;
      const py=(inverseVP[1]*x+inverseVP[5]*y+inverseVP[9]*d+inverseVP[13])/w;
      const pz=(inverseVP[2]*x+inverseVP[6]*y+inverseVP[10]*d+inverseVP[14])/w;
      if(w===0 || !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade contains an invalid corner.');
      }
      if(iteration===0) {
        const lx=rx*px+ry*py+rz*pz, ly=ux*px+uy*py+uz*pz, lz=zx*px+zy*py+zz*pz;
        minX=Math.min(minX,lx);maxX=Math.max(maxX,lx);minY=Math.min(minY,ly);maxY=Math.max(maxY,ly);
        minZ=Math.min(minZ,lz);maxZ=Math.max(maxZ,lz);
        centerX+=px/8;centerY+=py/8;centerZ+=pz/8;
      } else radius=Math.max(radius,Math.hypot(px-centerX,py-centerY,pz-centerZ));
    }
  }
  if(resolution) {
    // Quantize the sphere radius and allow a texel of guard space before snapping its center.
    radius=Math.ceil(radius*16)/16;
    const extent=radius*resolution/(resolution-2), texel=2*extent/resolution;
    const cx=Math.round((rx*centerX+ry*centerY+rz*centerZ)/texel)*texel;
    const cy=Math.round((ux*centerX+uy*centerY+uz*centerZ)/texel)*texel;
    minX=cx-extent;maxX=cx+extent;minY=cy-extent;maxY=cy+extent;
  }
  minZ-=padding;maxZ+=padding;
  const width=maxX-minX,height=maxY-minY,depth=maxZ-minZ;
  if (!(width>0) || !(height>0) || !(depth>0) || !Number.isFinite(width+height+depth)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade bounds are degenerate.');
  }
  const sx=2/width,sy=2/height,sz=1/depth;
  const tx=-maxX/width-minX/width,ty=-maxY/height-minY/height,tz=-minZ/depth;
  if(!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)
    || !Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade matrix exceeds Float64 range.');
  }
  // Compose basis and reversed orthographic scale directly; no temporary matrices or row-major transposes.
  out[offset]=sx*rx;out[offset+4]=sx*ry;out[offset+8]=sx*rz;out[offset+12]=tx;
  out[offset+1]=sy*ux;out[offset+5]=sy*uy;out[offset+9]=sy*uz;out[offset+13]=ty;
  out[offset+2]=sz*zx;out[offset+6]=sz*zy;out[offset+10]=sz*zz;out[offset+14]=tz;
  out[offset+3]=0;out[offset+7]=0;out[offset+11]=0;out[offset+15]=1;
  return out;
}

/**
 * Write monotonically increasing practical cascade split distances without allocating.
 * @param out Destination with at least count elements.
 * @param count Cascade count, integer 1 through 4.
 * @param near Positive finite near distance.
 * @param far Finite full-camera far distance.
 * @param shadowDistance Shadow cutoff, clipped to far and greater than near.
 * @param lambda Logarithmic weight in [0,1]; zero gives uniform splits.
 * @returns The supplied output, unchanged when the inputs cannot represent distinct splits.
 * @example writeCascadeSplits(out,4,1,1000,200,0.5);
 * @stability stable
 */
export function writeCascadeSplits(out:Float64Array,count:number,near:number,far:number,shadowDistance:number,lambda:number):Float64Array {
  assertClipDistances(near,far);
  const end=Math.min(far,shadowDistance);
  if(!Number.isInteger(count) || count<1 || count>4 || out.length<count || !Number.isFinite(shadowDistance)
    || end<=near || !Number.isFinite(lambda) || lambda<0 || lambda>1) {
    throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Invalid cascade split parameters.');
  }
  // First validate all values; only then publish them. Log-space interpolation avoids far/near overflow.
  for(let pass=0;pass<2;pass++) {
    let previous=near;
    for(let i=0;i<count;i++) {
      const t=(i+1)/count;
      const value=i===count-1?end:lambda*Math.exp(Math.log(near)*(1-t)+Math.log(end)*t)
        +(1-lambda)*(near*(1-t)+end*t);
      if(!(value>previous) || !Number.isFinite(value)) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_PROJECTION,'Cascade splits cannot be represented distinctly.');
      }
      if(pass===1)out[i]=value;
      previous=value;
    }
  }
  return out;
}
