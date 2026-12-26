// Childhood Arcade - game screen shader (shared by every platform). Keep this file ASCII-only.
// mode 0 = original pixels (nearest)
// mode 1 = HD: Scale2x/EPX-style edge rounding (staircases become finer, blocks rounder) + mild vibrance
// mode 2 = CRT: the HD image plus scanlines and a light phosphor mask
// 5 texture fetches per pixel, so weak TV GPUs keep 60 fps. Texture filter must be LINEAR for modes 1/2
// (samples are taken exactly at texel centres, so LINEAR returns the exact source colour).
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D image;
uniform int xrgb;
uniform int mode;
uniform vec2 texSize;
uniform vec2 outSize;
varying mediump vec2 v;

vec3 fetch(vec2 uv){
  vec4 c = texture2D(image, uv);
  return xrgb == 1 ? c.bgr : c.rgb;
}

bool same(vec3 a, vec3 b){
  vec3 d = a - b;
  return dot(d, d) < 0.012;
}

vec3 vibrance(vec3 c){
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 1.18);          // saturation +18%
  c = (c - 0.5) * 1.08 + 0.5;         // contrast +8%
  return clamp(c * 1.04, 0.0, 1.0);   // brightness +4%
}

void main(){
  if (mode == 0) { gl_FragColor = vec4(fetch(v), 1.0); return; }

  // Edge rounding on a 2x virtual grid (EPX / Scale2x rules, evaluated per output pixel).
  vec2 texel = v * texSize;
  vec2 base = floor(texel);
  vec2 fr = fract(texel);
  vec2 c0 = (base + 0.5) / texSize;
  vec2 dx = vec2(1.0 / texSize.x, 0.0);
  vec2 dy = vec2(0.0, 1.0 / texSize.y);
  vec3 P = fetch(c0);
  vec3 A = fetch(c0 - dy);   // above
  vec3 B = fetch(c0 + dx);   // right
  vec3 C = fetch(c0 - dx);   // left
  vec3 D = fetch(c0 + dy);   // below
  bool ca = same(C, A), ab = same(A, B), db = same(D, B), cd = same(C, D);
  vec3 col = P;
  if (fr.x < 0.5 && fr.y < 0.5) { if (ca && !cd && !ab) col = A; }
  else if (fr.x >= 0.5 && fr.y < 0.5) { if (ab && !ca && !db) col = B; }
  else if (fr.x < 0.5 && fr.y >= 0.5) { if (cd && !ca && !db) col = C; }
  else { if (db && !ab && !cd) col = D; }
  col = vibrance(col);

  if (mode == 2) {
    // Scanlines: bright in the middle of each source line, darker at its edges.
    float scan = 0.62 + 0.38 * sin(fr.y * 3.14159265);
    // Phosphor mask: RGB triad every 3 screen pixels, kept subtle.
    float px = mod(gl_FragCoord.x, 3.0);
    vec3 mask = px < 1.0 ? vec3(1.0, 0.86, 0.86) : (px < 2.0 ? vec3(0.86, 1.0, 0.86) : vec3(0.86, 0.86, 1.0));
    col = clamp(col * scan * mask * 1.22, 0.0, 1.0);
  }
  gl_FragColor = vec4(col, 1.0);
}
