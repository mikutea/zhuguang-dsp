// Straight alpha, in the four-radius coordinate system of photosphere.ts.
// Evaluate the footprint before branching. Flow should not blur the fine strands.
vec4 stellar(vec2 tex, float clock) {
  vec2 dx = dFdx(tex), dy = dFdy(tex);
  vec2 p = 4. * (tex - .5);
  float r = length(p);
  if (r > 1.55) return textureGrad(plasma, tex, dx, dy);

  vec2 flow = sin(vec2(dot(p, vec2(6., -4.)), dot(p, vec2(4., 8.))) + clock * vec2(.63, -.82));
  if (r > 1.) {
    // Keep the footpoints fixed as plasma rises and falls along each arch.
    float h = r - 1.;
    float sweep = sin(16. * h - 1.75 * clock + 1.9 * flow.x);
    float lift = h * (1. - smoothstep(.29, .55, h));
    vec2 offset = p * (.102 * flow.y + .02 * sweep) + vec2(-p.y, p.x) * (.086 * flow.x);
    vec4 corona = textureGrad(plasma, tex + .25 * lift * offset, dx, dy);
    // Separate the brighter strands from the soft, stationary falloff.
    float strand = smoothstep(.06, .32, corona.a - .095 / (.095 + h));
    float crest = strand * smoothstep(.02, .22, h) * (.21 * sweep + .08 * flow.x);
    corona.a *= 1. + crest;
    corona.rgb += vec3(.09, .31, .17) * crest;
    return corona;
  }

  // Project differential drift onto the hemisphere. Fine convection moves
  // through the larger vortices independently of their slow rotation.
  float depth = max(0., 1. - dot(p, p));
  vec2 swirl = sin(p.yx * vec2(16., -21.) + 1.8 * flow + vec2(.72, -.95) * clock);
  vec2 drift = vec2(.045 * sin(.24 * clock + p.y), 0.) + .016 * flow;
  vec2 q = tex + .25 * depth * (drift + .008 * swirl);
  vec4 body = textureGrad(plasma, q, dx, dy);
  vec3 cells = textureGrad(plasma, q - .006 * depth * (swirl + flow), dx, dy).rgb;
  body.rgb += (cells - body.rgb) * .155 + vec3(.033, .073, .11) * (swirl.x * flow.y);
  return body;
}
