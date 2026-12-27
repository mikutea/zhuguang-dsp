#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 uv;
layout(location=3) in vec2 material;
uniform mat3 orientation;
uniform float extent;
out vec3 world;
out vec3 n;
out vec2 tex;
flat out vec2 finish;
void main() {
  world = orientation * position;
  n = orientation * normal;
  tex = uv;
  finish = material;
  gl_Position = vec4(world.xy / extent, -0.5 * world.z, 1.0 - world.z * 0.13);
}