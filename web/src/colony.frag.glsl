#version 300 es
precision highp float;

uniform sampler2D terrain, works, weather;
uniform vec4 axis;
uniform vec3 sun;
uniform vec3 clockPhase; // surface, high cloud, moving cargo
uniform vec2 disc;
out vec4 color;

const float invTau = .159154943091895;
const float spacing = 21./2048.;

// The longitude wraps at the antimeridian. Use the shorter arc for the
// footprint of a pixel there, too, or a vertical seam gets the lowest mip.
vec2 gradient(vec2 d) {
  return vec2(d.x - round(d.x), d.y);
}

vec2 project(vec2 p, float z) {
  vec2 q = mat2(axis.x, axis.y, -axis.y, axis.x) * p;
  vec2 meridian = mat2(axis.z, -axis.w, axis.w, axis.z) * vec2(q.y, z);
  return vec2(atan(q.x, meridian.y), -2. * asin(clamp(meridian.x, -1., 1.))) * invTau + .5;
}

void main() {
  // Orthographic camera. Intersect the ray with the front hemisphere, and
  // again with the weather shell. Only the planet rotates in the sun frame.
  float radius=disc.y;
  vec2 p = (gl_FragCoord.xy - disc.x) / radius;
  float r2 = dot(p,p);
  float z = sqrt(max(0.,1. - r2));
  vec3 n = vec3(p,z);
  float rad = sqrt(r2);
  float mu = dot(n,sun);
  float day = smoothstep(-.17,.32,mu);
  float warmth = smoothstep(.0,1.,.5+.5*mu);
  vec2 uv = project(p,z) + vec2(clockPhase.x,0.);
  vec2 dx = gradient(dFdx(uv)), dy = gradient(dFdy(uv));
  vec2 air = project(p*.993,sqrt(max(0.,1.-r2*.986049))) + vec2(clockPhase.y,0.);
  air.y *= 2.57;
  vec2 ax = gradient(dFdx(air)), ay = gradient(dFdy(air));
  float edge = rad-1.;
  float coverage = clamp(.5-edge*radius,0.,1.);
  float limb = exp(-abs(edge)*132.);
  vec3 rim = (vec3(.27,.65,1.08)*limb +
              vec3(.07,.25,.63)*exp(-abs(edge)*46.) +
              vec3(.04,.12,.34)*exp(-abs(edge)*19.)) * (.25+.79*warmth);
  rim += vec3(.93,.50,.12) * pow(warmth,9.) * exp(-abs(edge)*27.);
  vec4 outside=vec4(rim, min(1.,max(rim.r,rim.b))) * (1.-smoothstep(.041,.082,edge));
  if (coverage <= 0.) {
    color=outside;
    return;
  }

  vec3 rock = textureGrad(terrain,uv,dx*.66,dy*.66).rgb;
  vec3 site = textureGrad(works,uv,dx*.78,dy*.78).rgb;
  float land = smoothstep(.01,.22,rock.g-rock.b+.02);
  float sea = smoothstep(.01,.20,rock.b-rock.r)*(1.-land);
  float apron = smoothstep(.003,.205,site.r);
  // Sun-facing edges of the decking catch the light. The raised sections
  // cast a small shadow on the water or terrain at their foot.
  vec2 lip = vec2(.00076,-.00135);
  float wall = textureGrad(works,uv+lip,dx,dy).r;
  float corner = textureGrad(works,uv-lip,dx,dy).r;
  rock = mix(rock * vec3(.98,.94,1.02),rock * vec3(.78,.85,1.13),land);
  rock += sea * vec3(.005,.07,.095);
  vec3 plates = vec3(.074,.12,.19) + vec3(.93,.97,1.04) * pow(site.r,1.48);
  plates += vec3(.04,.12,.25) * site.g + vec3(.38,.12,.01) * site.b;
  plates += (wall-corner) * vec3(.32,.26,.23);
  rock=mix(rock*(1.-smoothstep(.015,.21,wall)*.51),plates,apron);
  float incidence = sqrt(max(0.,mu));
  vec3 sunlight = mix(vec3(1.26,.72,.48),vec3(1.05,1.06,1.10),smoothstep(-.1,.44,mu));
  vec3 surface = rock * (vec3(.06,.095,.19) + sunlight * day * (.43+.55*incidence));
  vec3 halfway=normalize(vec3(0.,0.,1.)+sun);
  float spec=pow(max(0.,dot(halfway,n)),118.);
  surface+=vec3(1.,.88,.70)*spec*day*(sea*(1.-apron)*.66+.14*site.r);

  // Distinct circuits share the map with the buildings. There is no glow
  // baked into daytime terrain. Safety lights come on first at low sun.
  vec2 halo=textureLod(works,uv,4.15).gb;
  vec2 district=textureLod(works,uv,5.8).gb;
  vec2 dusk=vec2(1.)-smoothstep(vec2(-.20,-.18),vec2(.07,.095),vec2(mu));
  vec2 power = (site.gb * 1.48 + 1.10*halo + .72*district) * dusk;
  float centers = abs(uv.y-.5);
  float lane = min(centers,abs(centers-spacing));
  float freight = fract(uv.x*32.+clockPhase.z*(centers<.5*spacing?1.:-1.));
  float cars = (1.-smoothstep(.025,.14,abs(freight-.5))) *
    (1.-smoothstep(.0004,.003+length(dx+dy)*.18,lane));
  float chain = pow(max(0.,cos(uv.x*100.53096 - clockPhase.z*6.2831853)),8.);
  float station = 1.-smoothstep(.006,.017,length(vec2((fract(uv.x*16.+.43359375)-.5)/16.,uv.y-.5)));
  power += vec2(.05,.093)*station*chain*dusk;
  vec3 light = vec3(.075,.695,1.74)*power.x + vec3(1.85,.804,.116)*power.y;
  light = light/(.94 + .34*light);
  light += vec3(.09,.12,.13)*smoothstep(1.,1.72,max(power.x,power.y));
  light += vec3(.68,.97,1.16)*cars*(.24+.76*dusk.r);
  surface += light * smoothstep(0.,.46,z);

  float low=textureGrad(weather,air,ax,ay).r;
  float cirrus=textureGrad(weather,air*vec2(2.,1.28)+.215,ax*2.,ay*2.).r;
  float haze=pow(smoothstep(.23,.94,low+.17*(cirrus-.4)),2.)*(.81-.46*apron);
  vec3 cloud=mix(vec3(.07,.113,.25),vec3(1.11,1.08,1.12)*(.63+.37*incidence),day);
  surface=mix(surface,cloud,haze);
  float scatter=pow(1.-z,2.8);
  surface = surface*(1.-.38*scatter) + vec3(.12,.455,1.)*(.21+.62*day)*scatter;
  surface += vec3(.02,.064,.148)*(.34+.66*day) + rim;
  color = mix(outside,vec4(surface,1.),coverage);
}
