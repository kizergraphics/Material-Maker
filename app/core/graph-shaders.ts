import { SIDE } from "./volume";

export const header = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
const int N=${SIDE};
`;

export const evolve =
  header +
  `
uniform sampler2D field;
uniform vec2 rates;
out vec2 result;
vec2 getCell(ivec3 p) {
  ivec2 q=(p.xy+N)%N;
  return texelFetch(field,ivec2(q.x,q.y+clamp(p.z,0,N-1)*N),0).rg;
}
void main(){
  ivec2 q=ivec2(gl_FragCoord.xy);
  ivec3 p=ivec3(q.x,q.y%N,q.y/N);
  ivec3 x=ivec3(1,0,0),y=ivec3(0,1,0),z=ivec3(0,0,1);
  vec2 v=getCell(p);
  vec2 lap=getCell(p-x)+getCell(p+x)+getCell(p-y)+getCell(p+y)+getCell(p-z)+getCell(p+z)-6.*v;
  float reaction=v.x*v.y*v.y;
  result=clamp(v+vec2(.12,.06)*lap+vec2(-reaction,reaction)+vec2(rates.x*(1.-v.x),-(rates.x+rates.y)*v.y),0.,1.);
}
`;

export const common =
  header +
  `
float sat(float v){return clamp(v,0.,1.);}
float ease(float x){return smoothstep(0.,1.,x);}
vec4 gray(float v){return vec4(vec3(v),1.);}
struct Layer { vec4 color; vec4 props; };
Layer stackLayers(Layer a,Layer b,float mask,float shift,float edge,float opacity){
  float raised=sat(b.props.x+shift);
  float w=sat(mask)*opacity*ease(.5+(raised-a.props.x)/(2.*edge));
  return Layer(vec4(mix(a.color.rgb,b.color.rgb,w),1.),mix(a.props,vec4(max(a.props.x,raised),b.props.yz,1.),w));
}
// JS hash2d multiplies signed integers as doubles, rounding the low bits
// of large products to nearest-even before its final unsigned shift.
uint hashBits(ivec2 p,int seed){
  uint h=uint(p.x)*374761393u+uint(p.y)*668265263u+uint(seed)*69069u;
  int n=int(h^(h>>13));
  uint v=uint(n)*1274126177u;
  int bits=int(floatBitsToUint(abs(float(n))*1274126177.)>>23)-179;
  if(bits>0){
    uint stepSize=1u<<bits;
    v=(v+stepSize/2u-1u+((v>>bits)&1u)) & ~(stepSize-1u);
  }
  return v^(v>>16);
}
float grad(ivec2 cell,vec2 delta,int n,int seed){
  uint k=hashBits(((cell%n)+n)%n,seed)>>29;
  vec2 signXY=vec2((k&1u)==0u?1.:-1.,(k&2u)==0u?1.:-1.);
  if(k>=4u) return dot(delta,signXY)*.7071067811865476;
  return (k<2u?delta.x:delta.y)*signXY.x;
}
float noiseAt(vec2 uv,int n,int seed){
  vec2 p=uv*float(n),d=fract(p);
  ivec2 q=ivec2(floor(p));
  vec2 t=d*d*d*(d*(d*6.-15.)+10.);
  float a=grad(q,d,n,seed),b=grad(q+ivec2(1,0),d-vec2(1.,0.),n,seed);
  float c=grad(q+ivec2(0,1),d-vec2(0.,1.),n,seed),e=grad(q+1,d-1.,n,seed);
  return clamp(1.5*mix(mix(a,b,t.x),mix(c,e,t.x),t.y),-1.,1.);
}
float clouds(vec2 uv,int n,int seed){
  int f=(n+1)/2;
  vec2 p=uv+vec2(noiseAt(uv,f,seed+101),noiseAt(uv,f,seed+307))*(.7/float(n));
  float a=1.,v=0.,total=0.;
  for(int i=0;i<5;i++){v+=noiseAt(p,n,seed+53*i)*a;total+=a;a*=.52;n*=2;}
  return ease(v/total*.5+.5);
}
float voronoi(vec2 uv,int n,int seed){
  vec2 p=uv*float(n);
  float best=10.;
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    ivec2 cell=ivec2(floor(p))+ivec2(i,j),q=(cell+n)%n;
    vec2 off=vec2(hashBits(q,seed),hashBits(q,seed+7919))/4294967295.;
    best=min(best,length(vec2(cell)+off-p));
  }
  return sat(best*1.41421356237);
}
float brick(vec2 uv,vec2 grid,float stagger,float mortar){
  vec2 p=uv*grid;
  p.x+=mod(floor(p.y),2.)*stagger;
  vec2 d=min(fract(p),1.-fract(p));
  return step(mortar*.5,min(d.x,d.y));
}
float angular(vec2 p,float scale){
  float t=all(equal(p,vec2(0.)))?0.:atan(p.y,p.x)/6.28318530718;
  return fract(fract(t+1.)*scale);
}
float ramp(float x,float m){return x<m?x/m*.5:.5+(x-m)/(1.-m)*.5;}
float finiteOrZero(float n){return isnan(n)||isinf(n)?0.:n;}
Layer surfaceAt(sampler2D cells,vec2 uv,int size,int seed,vec3 bed,vec3 stone,
                float leaf,float groundMix,float coverage,float grainAmount,float rough){
  float grain=grainAmount*noiseAt(uv,size*8,seed+83);
  float grit=noiseAt(uv,size*2,seed+31);
  vec2 p=uv*float(size);
  float peak=0.,tint=1.;
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    ivec2 cell=ivec2(floor(p))+ivec2(i,j),q=(cell+size)%size;
    vec4 a=texelFetch(cells,q,0),b=texelFetch(cells,q+ivec2(0,size),0);
    vec2 delta=p-vec2(cell)-a.xy;
    if(dot(delta,delta)>=b.x*b.x)continue;
    vec2 d=vec2(dot(delta,a.zw),dot(delta,vec2(-a.w,a.z)))/b.xy;
    float taper=1.-pow(abs(d.x),1.6);
    float cap=mix(1.-dot(d,d),taper*taper-d.y*d.y,leaf);
    if(cap<=0.)continue;
    float vein=leaf*max(0.,1.-abs(d.y)*18.);
    float z=b.z*(sqrt(cap)+vein*cap*.32)*ease(b.x/.1);
    tint=mix(tint,b.w,ease(.5+(z-peak)/.04)*ease(z/.02));
    peak=max(z,peak);
  }
  float ground=groundMix*ease(.5+grit*1.4+grain*.35)*coverage;
  float mask=mix(ground,1.,ease(peak/.07));
  vec3 c=mix(bed,stone,mask)*(1.+mask*(tint-1.)+grit*.12+grain*.24);
  float h=sat(.16+grit*.08+grain*(.05+groundMix*.1)+ground*.13+peak);
  return Layer(vec4(clamp(c,0.,1.),1.),vec4(h,sat(mix(.91,rough,mask)+grain*.12),0.,mask));
}
Layer volumeAt(sampler2D field,vec2 uv,int cut,int endZ,float density,vec4 matrixColor,vec4 growth){
  vec2 p=fract(uv)*float(N);
  ivec2 q=ivec2(p),s=(q+1)%N;
  vec2 t=fract(p);
  float a=0.,h=0.,mass=0.;
  for(int z=cut;z>=endZ && a<.9999;z--){
    int y=q.y+z*N,k=s.y+z*N;
    float lo=mix(texelFetch(field,ivec2(q.x,y),0).g,texelFetch(field,ivec2(s.x,y),0).g,t.x);
    float hi=mix(texelFetch(field,ivec2(q.x,k),0).g,texelFetch(field,ivec2(s.x,k),0).g,t.x);
    float b=mix(lo,hi,t.y),w=(1.-a)*sat(b*density);
    h+=w*float(z+1)/float(N);
    mass+=w*b;
    a+=w;
  }
  return Layer(mix(matrixColor,growth,sat(a*.45+mass)),vec4(h,.85-.5*a,0.,a));
}
`;

export const resolveMaps =
  header +
  `
uniform sampler2D props, normalMap, aoMap;
uniform bool deriveNormal, deriveAO;
uniform float strength;
layout(location=0) out vec4 normal;
layout(location=1) out vec4 scalarMaps;
vec4 sampleAt(ivec2 delta){
  ivec2 size=textureSize(props,0);
  return texelFetch(props,(ivec2(gl_FragCoord.xy)+size+delta)%size,0);
}
void main(){
  ivec2 q=ivec2(gl_FragCoord.xy);
  vec4 c=sampleAt(ivec2(0));
  vec4 l=sampleAt(ivec2(-1,0)),r=sampleAt(ivec2(1,0));
  vec4 d=sampleAt(ivec2(0,-1)),u=sampleAt(ivec2(0,1));
  vec3 n=normalize(vec3(vec2(l.w-r.w,d.w-u.w)*strength*2.,1.));
  normal=deriveNormal?vec4(n*.5+.5,1.):texelFetch(normalMap,q,0);
  float ao=deriveAO?1.-max(0.,(l.x+r.x+d.x+u.x)*.25-c.x)*2.5:texelFetch(aoMap,q,0).r;
  scalarMaps=floor(clamp(vec4(c.xyz,ao),0.,1.)*255.+.5)/255.;
}
`;
