// Current/previous finite Reversed-Z clips and temporal reconstruction controls.
struct TAAFrame {
  params:vec4<f32>,
  clips:vec4<f32>,
  viewport:vec4<f32>,
  previousJitter:vec4<f32>,
};
@group(0) @binding(0) var<uniform> taaFrame:TAAFrame;
