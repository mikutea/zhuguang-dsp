#version 300 es
precision highp float;
in vec3 world;
in vec3 n;
in vec2 tex;
flat in vec2 finish;
uniform vec3 star;
uniform sampler2D plasma;
uniform float time;
out vec4 color;
const vec3 warm = vec3(1.,.575,.212);
const vec3 cyan = vec3(.24,.747,1.);
const vec3 ice = vec3(.40,.63,1.);
const vec3 ivory = vec3(1.,.886,.724);

float line(float x, float width) {
  float dx = max(fwidth(x),.0001);
  return 1. - smoothstep(width-dx*.46,width+dx*.46,abs(fract(x+.5)-.5));
}
float maskEdge(float x){return smoothstep(.02,.07,x)*(1.-smoothstep(.93,.98,x));}
float hash(vec2 p) {
  vec3 v=fract(p.xyx*vec3(.1431,.1030,.0973));
  v+=dot(v,v.yxz+33.33);
  return fract((v.x+v.y)*v.z);
}
float shine(vec3 r, vec3 l, float power) {
  return pow(max(0.,dot(r,normalize(l))),power);
}
/* STELLAR */
void main(){
  float kind=finish.x, seed=finish.y;
  if(kind > 7.5) {
    color = stellar(tex,time);
    return;
  }
  vec3 view = normalize(vec3(0.,0.,7.6923)-world);
  vec3 N = normalize(n);
  bool underside = dot(N,view)*dot(N,world)<0.;
  if((kind>.5 && kind<2.5) || kind>5.5) N=normalize(mix(normalize(world),N*sign(dot(N,world)),.105));
  if(dot(N,view)<0.) N=-N;
  vec3 beam = star-world;
  float dist = length(beam);
  vec3 L = beam / dist;
  vec3 R = reflect(-view,N);
  float edge = pow(max(0.,1.0-abs(dot(N,view))),3.);
  float fire = max(0.,dot(L,N))/(.68+dist*dist);
  float gleam = shine(R,L,19.) + .32*shine(R,L,3.);
  float earth = shine(R,vec3(-.76,-.82,-.62),4.) + .45*max(0.,-N.y);
  float fill = shine(R,vec3(.95,.77,.04),7.);
  float pin = shine(R,vec3(.62,.65,-.35),70.);
  vec3 sky = ice*(.47*earth+edge*.52) + ivory*(fill*.83+pin*.84);
  vec3 hot = vec3(1.,.594,.228)*(fire*1.21+gleam*.81);
  vec3 lit = vec3(.24,.307,.416)+sky+hot;
  float north = shine(R,vec3(-.46,.78,.33),14.);
  float soft = shine(R,vec3(-.49,.71,-.68),9.);
  vec3 bounce=vec3(.65,.84,1.)*(north + soft*.58);
  float seams = max(line(tex.y,.012),line(tex.x,.012));
  float cut = max(line(tex.y-.025,.007),line(tex.x-.024,.007));

  float speckle = hash(floor(tex*vec2(42.,30.))+seed);
  float grain = (speckle-.5)*.05;
  vec3 c;
  if(kind<.5) {
    // Recessed service decks: clusters of vents and ports, windows and narrow
    // work lights. Their distribution stays in the local coordinates of each bay.
    vec2 bay = tex*vec2(9.,4.);
    vec2 id = floor(bay);
    float r=hash(id+vec2(seed,seed*7.));
    float window = smoothstep(.14,.31,fract(bay.y))*(1.-smoothstep(.62,.82,fract(bay.y)))
      *smoothstep(.1,.21,fract(bay.x))*(1.-smoothstep(.73,.88,fract(bay.x)));
    c = lit*(.134+.196*r+.105*seed+grain) + vec3(.008,.017,.028);
    c*=1.-.46*max(line(bay.y,.044),line(bay.x,.027));
    c+=lit*(line(tex.y,.026)*.37+cut*.18);
    float lamp = step(.858,r)*window;
    c+=lamp*(r>.988 ? cyan : warm)*(.68+1.09*seed);
    c+=.21*lit*line(tex.y*3.,.026)*step(.54,r);
  } else if(kind<1.5 || kind>6.5){
    // The inner bands have dark graphite skins. Silver outer armour is made
    // of separately oriented plates, with a coarser seam around each bay.
    bool dark=kind>6.5;
    vec2 panels = dark ? vec2(3.,4.) : vec2(2.,2.);
    vec2 uv = tex*panels;
    vec2 id = floor(uv);
    float coat=hash(id + vec2(seed*20.,seed*17.2));
    float channel=max(line(uv.x,.01),line(uv.y,.012));
    float small=max(line(uv.x*4.,.009),line(uv.y*3.,.009));
    vec3 metal = vec3(.236,.292,.378)+sky*.78+bounce*.72;
    float shineBand = pow(max(0.,dot(normalize(world),normalize(vec3(-.48,.83,.32)))),18.);
    metal+=shineBand*vec3(.73,.75,.90);
    metal+=vec3(.72,.81,.99)*(.12+.43*shine(R,vec3(.75,.59,.05),14.));
    metal*=.61+.31*seed+.16*coat+grain;
    if (dark) metal=metal*.25+vec3(.026,.019,.022);
    metal += (ivory*.14+warm*.30)*hot;
    if(underside) {
      float facing = smoothstep(.33,.94,-world.z);
      float radius = length(world);
      if(radius>.94) {
        metal=metal*vec3(.84,.87,1.05) + vec3(.17,.205,.255) + hot*vec3(.085,.11,.18)*facing;
      }else{
        metal=metal*.12+hot*vec3(.53,.38,.15)*
          (.22+.23*coat+seed*.39)*(.32+.79*facing) + (gleam+.14*fire)*warm*.22;
        metal*=.52+.69*hash(floor(tex*vec2(21.,13.))+seed);
        metal+=warm*(.2*channel+.06*small);
      }
    }else if(length(world)>.94) metal=metal*1.31+.03;
    else if(!dark)metal*=.66;
    float longPort = step(.76,coat)*step(.64,fract(uv.x))*step(.87,fract(uv.y));
    float brace = max(line(uv.x-.044,.009),line(uv.y-.041,.006));
    c=metal*(1.-.43*channel-.12*small-.48*seams-.26*longPort)+brace*lit*.09;
    c+=ivory*.12*cut;
    c+=warm*longPort*.8;
    if(dark){
      c+=warm*line(uv.x*5.,.03)*step(.86,hash(floor(uv*4.)+seed))*.78;
      c+=ivory*step(.69,seed)*line(tex.y-.12,.014)*maskEdge(tex.x);
    }
  } else if (kind<2.5 || kind>5.5) {
    // Hexagonal absorber cells. Compare staggered rows in the same metric
    // and filter their edges in pixel space so distant bands do not shimmer.
    bool prism=kind>5.5;
    vec2 uv=tex*(prism ? vec2(9.,11.) : vec2(9.,12.));
    vec2 scale=vec2(1.,1.73205);
    vec2 a=mod(uv,scale)-scale*.5;
    vec2 b=mod(uv+scale*.5,scale)-scale*.5;
    vec2 offset=dot(a,a)<dot(b,b)?a:b;
    vec2 cell=uv-offset;
    vec2 axis=abs(offset);
    float hex=max(axis.x,dot(axis,vec2(.5,.866025)));
    float grad=max(.001,max(fwidth(uv.x),fwidth(uv.y)));
    float pattern=1.-smoothstep(.38,.94,grad);
    float divider=smoothstep(.438-.45*grad,.438+.45*grad,hex)*pattern;
    float variation=hash(floor(cell*3.)+seed);
    float hairline=max(line(tex.y*4.,.009),line(tex.x*3.,.008));
    vec3 base=prism ? vec3(.005,.176,.263) : vec3(.007,.048,.135);
    vec3 coating=prism ? vec3(.096,.815,.945) : vec3(.108,.342,.827);
    float glint=shine(R,vec3(-.68,.73,-.45),30.)+.51*shine(R,vec3(.67,.62,-.23),19.);
    float scatter=.056+glint+.30*fill+.74*pin+.086*earth;
    c=base*(.78+.21*seed+.27*variation*pattern)+coating*scatter;
    c+=bounce*vec3(.19,.44,.59);
    c+=coating*(.23+.21*variation)*divider+vec3(.08,.14,.20)*hairline;
    c+=glint*vec3(.82,.87,.93)*(.74+variation*.22);
    if(underside){
      c=base*(.96+.34*seed+.42*variation*pattern) + coating*(divider*.40+.13*hairline+scatter*.3);
      c+=hot*vec3(.105,.119,.21)*smoothstep(.05,.8,-world.z);
      if(prism)c+=vec3(.06,.21,.23);
    }
    c*=1.-.71*seams;
    c+=cut*(.3*lit+coating*.26);
    if(prism){
      float v=tex.y-(seed>.48?.37:.63);
      float trace=exp(-abs(v)*23.);
      c+=coating*trace*(.44+1.32*step(.31,seed))*maskEdge(tex.x);
      c+=vec3(.22,.86,1.)*line(tex.y*8.,.018)*.105;
    }
  } else if (kind<3.5) {
    c=lit*1.44+vec3(.15,.11,.065)+ivory*.21;
  } else {
    c = kind<4.5 ? vec3(1.5,.70+.31*seed,.32+.25*seed) : vec3(.36,.87,1.25);
    c*=.85+.30*pow(.5+.5*sin(time*1.96+seed*36.),4.);
  }
  if (underside && kind<.5) c*=vec3(.92,.77,.66);
  float rimlight = shine(R,vec3(.76,.43,-.97),4.)+shine(R,vec3(.19,.8,-.61),9.);
  c += ivory*(cut+seams)*.25*(rimlight+gleam);
  // Photospheric scatter on the shadow side and light catching the silhouette.
  float proj = length(world.xy/(1.-world.z*.13)-star.xy);
  float haze = exp(-max(0.,proj-.21)*4.3);
  c += vec3(.44,.14,.021)*haze*(world.z<0. ? 1.18 : .42);
  c += (ice*.12+warm*fire*.22)*edge;
  c += (hot*.27+ivory*.16)*smoothstep(.91,.98,abs(N.z))*cut;
  // Atmospheric bounce from the illuminated planet just below the shell.
  float limb = smoothstep(.19,1.02,-world.y);
  c = mix(c,vec3(.18,.312,.558),.15*limb);
  c += vec3(.042,.067,.115)*limb*limb;
  c += vec3(.078,.045,.024)*smoothstep(.48,1.15,world.x*.78+world.y);
  color=vec4(c,1.);
}
