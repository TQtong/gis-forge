// Frame ABI for the linear HDR optical compositor.
struct OpticsFrame {
  controls:vec4<f32>,
  lens:vec4<f32>,
  grading:vec4<f32>,
  filterParams:vec4<f32>,
  sun:vec4<f32>,
  viewport:vec4<f32>,
};
@group(0) @binding(0) var<uniform> opticsFrame:OpticsFrame;
