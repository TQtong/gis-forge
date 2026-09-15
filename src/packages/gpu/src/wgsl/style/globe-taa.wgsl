@group(2) @binding(0) var taaCurrent:texture_2d<f32>;
@group(2) @binding(1) var taaPrevious:texture_2d<f32>;
@group(2) @binding(2) var taaVelocity:texture_2d<f32>;
@group(2) @binding(3) var taaNormal:texture_2d<f32>;
@group(2) @binding(4) var taaDepth:texture_depth_2d;
@group(2) @binding(5) var taaPreviousDepth:texture_2d<f32>;
@group(2) @binding(6) var taaPreviousNormal:texture_2d<f32>;

struct TAAOutput {
  @location(0) outputColor:vec4<f32>,
  @location(1) historyColor:vec4<f32>,
  @location(2) historyDepth:f32,
  @location(3) historyNormal:vec4<f32>,
};

fn taaLinearDepth(raw:f32,near:f32,far:f32)->f32{
  if(raw<=0.0){return far;}
  return near/(near/far+raw*(1.0-near/far));
}

fn taaNeighborhood(pixel:vec2<i32>)->array<vec3<f32>,2>{
  let dims=vec2<i32>(textureDimensions(taaCurrent));var low=vec3<f32>(1.0e20);var high=vec3<f32>(-1.0e20);
  for(var y:i32=-1;y<=1;y++){for(var x:i32=-1;x<=1;x++){
    let samplePixel=clamp(pixel+vec2<i32>(x,y),vec2<i32>(0),dims-vec2<i32>(1));let color=textureLoad(taaCurrent,samplePixel,0).rgb;
    low=min(low,color);high=max(high,color);
  }}
  return array<vec3<f32>,2>(low,high);
}

fn computeColor(input:FragmentInput)->TAAOutput{
  let pixel=vec2<i32>(input.position.xy);let dims=vec2<i32>(textureDimensions(taaCurrent));let current=textureLoad(taaCurrent,pixel,0);
  let rawDepth=textureLoad(taaDepth,pixel,0);let normal=textureLoad(taaNormal,pixel,0);
  var resolved=current;
  if(taaFrame.params.x>0.5){
    let uv=(vec2<f32>(pixel)+vec2<f32>(0.5))/vec2<f32>(dims);let motion=textureLoad(taaVelocity,pixel,0).xy;
    // G-buffer motion intentionally uses unjittered UVs. Add the raster offset
    // delta here so static geometry and sky sample the matching previous pixel.
    let jitterDelta=vec2<f32>(
      (taaFrame.previousJitter.x-taaFrame.viewport.z)/f32(dims.x),
      -(taaFrame.previousJitter.y-taaFrame.viewport.w)/f32(dims.y));
    let previousUv=uv+motion+jitterDelta;
    if(all(previousUv>=vec2<f32>(0.0))&&all(previousUv<=vec2<f32>(1.0))){
      let previousPixel=clamp(vec2<i32>(previousUv*vec2<f32>(dims)),vec2<i32>(0),dims-vec2<i32>(1));
      let historyDepth=textureLoad(taaPreviousDepth,previousPixel,0).x;
      let historyNormal=textureLoad(taaPreviousNormal,previousPixel,0);
      let currentDistance=taaLinearDepth(rawDepth,taaFrame.clips.x,taaFrame.clips.y);
      let previousDistance=taaLinearDepth(historyDepth,taaFrame.clips.z,taaFrame.clips.w);
      let depthValid=(rawDepth==0.0&&historyDepth==0.0)||abs(currentDistance-previousDistance)<=max(currentDistance,1.0)*0.02;
      var normalValid=true;if(rawDepth>0.0&&historyDepth>0.0){normalValid=dot(normalize(normal.xyz),normalize(historyNormal.xyz))>0.85;}
      let skyValid=rawDepth==0.0&&historyDepth==0.0;
      // A subpixel-only static camera can move a silhouette between sky and surface.
      // Keep that pair for antialiasing; real camera motion still requires finite depth agreement.
      let staticEdge=length(motion*vec2<f32>(dims))<0.01&&(rawDepth==0.0||historyDepth==0.0);
      if((depthValid||staticEdge)&&normalValid&&(normal.a>0.0||skyValid||staticEdge)){
        let bounds=taaNeighborhood(pixel);let history=clamp(textureLoad(taaPrevious,previousPixel,0).rgb,bounds[0],bounds[1]);
        let speed=length(motion*vec2<f32>(dims));let feedback=mix(taaFrame.params.z,taaFrame.params.y,clamp(speed/8.0,0.0,1.0));
        resolved=vec4<f32>(mix(current.rgb,history,feedback),current.a);
      }
    }
  }
  return TAAOutput(resolved,resolved,rawDepth,normal);
}
