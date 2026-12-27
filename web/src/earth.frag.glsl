#version 300 es
precision highp float;
uniform sampler2D cities;
uniform sampler2D clouds;
uniform vec2 pixel, phase;
uniform vec4 globe, axis;
out vec4 color;

// Project a ray from (0,0,3) through the image plane. The cloud deck has
// its own radius, so the parallax at grazing incidence follows the sphere.
vec2 hit(vec2 ray, float r2, float altitude) {
  float t = (8.48528137 - sqrt(max(0., 8. * (1. - r2) + (8. + r2) * altitude))) / (8. + r2);
  vec3 p = vec3(t * ray, 3. - 2.82842712 * t) * inversesqrt(1. + altitude);
  vec2 yz = mat2(axis.z, axis.w, -axis.w, axis.z) * p.yz;
  return vec2(.5 + atan(p.x, yz.y) * .159154943, 1. - asin(yz.x) * 1.018591636);
}

// Resolve warm points inside the broad light pools. The lattice is anchored
// to longitude and latitude, never to screen pixels or a frame counter.
float district(vec2 uv) {
  vec2 grid = mat2(1.,.37,-.71,1.) * (uv * vec2(10100., 400.));
  vec2 cell = floor(grid);
  vec3 h = fract(cell.xyx * vec3(.1031,.1030,.0973));
  h += dot(h,h.yzx + 33.33);
  h = fract((h.xxy + h.yzz) * h.zyx);
  vec2 p = fract(grid) - .12 - .76 * h.xy;
  float star = exp(-dot(p,p) * 21.);
  float pool = textureLod(clouds, uv * vec2(19.,5.), .5).r;
  return .09 + .34 * pool + star * (.26 + 2.3 * h.z * h.z);
}

void main() {
  vec2 screen = gl_FragCoord.xy * pixel;
  vec2 ray = (screen - globe.xy) / globe.z;
  float r2 = dot(ray, ray);
  float depth = (1. - sqrt(r2)) * globe.z / globe.w;
  if (depth < -75.) {
    color = vec4(0.);
    return;
  }

  ray = mat2(axis.x, axis.y, -axis.y, axis.x) * ray;
  float sun = .78 + .22 * smoothstep(-.11, .06, ray.x);
  float d = abs(depth);
  // Thin ionised rim, blue scattering and the much fainter outer halo.
  vec3 rim = vec3(.67,.52,.28) * exp(-.55*d*d) +
             vec3(.27,.55,.99) * exp(-.206*d) +
             vec3(.045,.28,.76) * exp(-.088*d) +
             vec3(.014,.082,.19) * exp(-.043*d);
  rim *= sun;
  if (depth < 0.) {
    color = vec4(rim, min(1.,rim.b));
    return;
  }

  vec2 ground = hit(ray, r2, 0.) + vec2(phase.x, 0.);
  vec2 weather = hit(ray, r2, .0023) + vec2(phase.y, 0.);
  float lights = texture(cities, ground, -.65).r;
  float glow = textureLod(cities, ground, 2.55).r;
  float flood = textureLod(cities, ground, 4.45).r;
  float low = texture(clouds, weather, -.38).r;
  float high = textureOffset(clouds, weather, ivec2(1,-2)).r;
  vec2 ice = hit(ray, r2, .0038) + vec2(phase.y, 0.);
  float cirrus = texture(clouds, ice * vec2(3.,1.23) + vec2(.26,-.1)).r;
  vec2 streak = weather * vec2(6.,2.17) + vec2(.18,-.31);
  float detail = texture(clouds, streak, -.35).r;
  float ridge = detail - textureOffset(clouds, streak, ivec2(1,-3)).r;
  float mist = smoothstep(.1, .99, low + .27 * (detail - .35));
  float density = mix(mist * mist, 1., .71 * cirrus * cirrus * cirrus);
  density = mix(density, .69, .48 * smoothstep(.64,.98,detail));
  float relief = clamp(.64 + 1.32 * (low - high) + .34 * (detail - .42) + .46 * ridge, .14, 1.24);
  float daylight = exp(-depth * .015);
  vec3 sea = vec3(.012,.045,.095) + vec3(.018,.049,.088) * min(1.,lights * 6.);
  sea *= (1. - .34 * high * high);
  vec3 sky = vec3(.074,.205,.346) * daylight * sun;
  vec3 deck = mix(vec3(.43,.51,.66), vec3(1.32,1.35,1.42), daylight);
  vec3 surface = mix(sea, deck * relief, density * .87) + sky;

  float beam = district(fract(ground));
  float core = smoothstep(.106, .92, lights);
  float spread = max(0., glow - .083) + .52 * max(0.,flood - .095);
  float spark = core * (.17 + .83 * beam) + spread * (.07 + .26 * beam);
  vec3 urban = vec3(1.38,.755,.18) * spark + vec3(.34,.20,.06) * spread +
               vec3(.84,.72,.66) * spark * spark * spark;
  surface += urban * (1. - .78 * density) * smoothstep(4., 23., depth);
  color = vec4(surface + rim, 1.);
}
