#version 300 es
// Path-traces one clay creature. All shapes are distance functions, so parts melt into each other like clay.
precision highp float;
precision highp int;

uniform sampler2D uBefore;   // the sum of all samples so far
uniform int uPass, uSamples;
uniform vec2 uSize;
uniform int uRole;           // the order of ROLES
uniform vec3 uClay;          // linear color
uniform float uYaw, uLean, uSquash, uNod;
uniform vec3 uLeftElbow, uLeftHand, uRightElbow, uRightHand; // from the shoulder, x points outwards. Left is on the left of the picture.
uniform int uEye;            // 0 open, 1 closed, 2 happy
uniform vec4 uLid;           // how far open (1 is all), slant, gaze x, gaze y
uniform float uEyeSize;
uniform vec4 uMouth;         // kind (0 line, 1 round, 2 open smile), half width, curve or height, y shift
uniform vec3 uBrow;          // 0 or 1, slant, height
out vec4 result;

const float PI = 3.14159265;

uvec4 seed;
vec4 random() {
  seed = seed * 1664525u + 1013904223u;
  seed.x += seed.y * seed.w; seed.y += seed.z * seed.x; seed.z += seed.x * seed.y; seed.w += seed.y * seed.z;
  seed ^= seed >> 16u;
  seed.x += seed.y * seed.w; seed.y += seed.z * seed.x; seed.z += seed.x * seed.y; seed.w += seed.y * seed.z;
  return vec4(seed) * (1.0 / 4294967296.0);
}
vec3 onSphere(vec2 u) { float z = 1.0 - 2.0 * u.x, a = 2.0 * PI * u.y; return vec3(sqrt(max(0.0, 1.0 - z * z)) * vec2(cos(a), sin(a)), z); }

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * h * k / 6.0; }
float ball(vec3 p, vec3 c, float r) { return length(p - c) - r; }
float ellipsoid(vec3 p, vec3 c, vec3 r) { p -= c; float a = length(p / r), b = length(p / (r * r)); return a * (a - 1.0) / max(b, 1e-4); }
float roundBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
float cone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a, pa = p - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(r1, r2, h);
}
// A cone with rounded ends whose side is a true tangent, for bodies.
float drop(vec3 p, float r1, float r2, float h) {
  vec2 q = vec2(length(p.xz), p.y);
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b), k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0.0, h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}

const float FLOOR = 0.05; // the belly hangs this far above the ground

float torso(vec3 p) {
  vec3 q = vec3(p.x, p.y - FLOOR, p.z * 1.06);
  if (uRole == 0) return drop(q - vec3(0, 0.51, 0), 0.51, 0.395, 0.42);
  if (uRole == 1) return roundBox(q - vec3(0, 0.52, 0), vec3(0.53, 0.52, 0.47), 0.33);
  if (uRole == 2) return drop(q - vec3(0, 0.52, 0), 0.52, 0.47, 0.21);
  if (uRole == 3) return drop(q - vec3(0, 0.55, 0), 0.55, 0.50, 0.12);
  if (uRole == 4) return drop(q - vec3(0, 0.53, 0), 0.53, 0.485, 0.17);
  if (uRole == 5) return drop(vec3(q.x * 0.9, q.y, q.z) - vec3(0, 0.52, 0), 0.52, 0.45, 0.12);
  if (uRole == 7) return drop(q - vec3(0, 0.51, 0), 0.51, 0.425, 0.30);
  if (uRole == 8) return drop(q - vec3(0, 0.53, 0), 0.53, 0.47, 0.14);
  if (uRole == 9) return drop(q - vec3(0, 0.53, 0), 0.53, 0.49, 0.18);
  if (uRole == 10) return drop(q - vec3(0, 0.52, 0), 0.52, 0.425, 0.18);
  if (uRole == 11) return drop(q - vec3(0, 0.52, 0), 0.52, 0.45, 0.14);
  if (uRole == 12) return ellipsoid(q, vec3(0, 0.555, 0), vec3(0.575, 0.555, 0.56));
  return drop(q - vec3(0, 0.52, 0), 0.525, 0.475, 0.20);
}

float leaf(vec3 p, vec3 c, vec3 r, float turn) {
  p -= c;
  float a = cos(turn), b = sin(turn);
  return ellipsoid(vec3(a * p.x + b * p.y, a * p.y - b * p.x, p.z), vec3(0), r);
}

/** What tells the roles apart, even without color. */
float crown(vec3 p, float d) {
  vec3 m = vec3(abs(p.x), p.yz);
  if (uRole == 0) {
    float c = cone(p, vec3(0, 1.20, 0), vec3(-0.015, 1.42, 0), 0.23, 0.125);
    c = smin(c, cone(p, vec3(-0.01, 1.42, 0), vec3(0.075, 1.545, 0), 0.115, 0.085), 0.05);
    c = smin(c, cone(p, vec3(0.075, 1.545, 0), vec3(0.20, 1.53, 0), 0.085, 0.066), 0.05);
    return smin(d, c, 0.22);
  }
  if (uRole == 1) return smin(d, cone(m, vec3(0.25, 1.00, 0), vec3(0.285, 1.165, 0), 0.11, 0.112), 0.12);
  if (uRole == 2) {
    vec3 q = vec3(p.x, p.y, p.z * 1.6);
    float up = smin(cone(q, vec3(-0.17, 1.08, 0), vec3(-0.205, 1.30, 0), 0.085, 0.10), leaf(p, vec3(-0.225, 1.41, -0.01), vec3(0.118, 0.27, 0.085), 0.12), 0.06);
    float fold = smin(cone(q, vec3(0.17, 1.08, 0), vec3(0.235, 1.37, 0), 0.085, 0.108), leaf(p, vec3(0.385, 1.335, 0.05), vec3(0.115, 0.235, 0.085), 0.86), 0.10);
    return smin(d, min(up, fold) * 0.64, 0.10);
  }
  if (uRole == 3) {
    float stalk = smin(cone(m, vec3(0.17, 1.14, 0), vec3(0.235, 1.35, 0), 0.05, 0.04), cone(m, vec3(0.235, 1.35, 0), vec3(0.33, 1.47, 0.02), 0.04, 0.04), 0.03);
    return smin(smin(d, stalk, 0.09), ball(m, vec3(0.355, 1.50, 0.02), 0.095), 0.04);
  }
  if (uRole == 4) return smin(d, cone(vec3(m.xy, m.z * 1.35), vec3(0.265, 1.06, 0), vec3(0.345, 1.345, 0), 0.155, 0.052) * 0.76, 0.07);
  if (uRole == 5) {
    float ear = ellipsoid(m, vec3(0.40, 1.07, 0), vec3(0.165, 0.165, 0.105));
    return smin(d, ear, 0.07);
  }
  if (uRole == 7) {
    // A crest that is swept to one side, like the feather of a quill.
    float c = leaf(p, vec3(0.16, 1.44, 0), vec3(0.092, 0.265, 0.075), -0.62);
    c = smin(c, leaf(p, vec3(0.02, 1.38, 0), vec3(0.085, 0.215, 0.075), -0.22), 0.05);
    c = smin(c, leaf(p, vec3(0.24, 1.275, 0), vec3(0.078, 0.215, 0.07), -1.08), 0.05);
    return smin(d, c, 0.08);
  }
  if (uRole == 8) {
    // A row of blunt bumps over the head and down the back.
    float c = 1e3;
    for (int i = 0; i < 4; i++) {
      float a = 0.26 + float(i) * 0.50;
      c = min(c, ball(m, vec3(0.56 * sin(a), 0.70 + 0.55 * cos(a), -0.06), 0.135 - 0.006 * float(i)));
    }
    return smin(d, c, 0.10);
  }
  if (uRole == 9) {
    float c = min(ball(p, vec3(-0.265, 1.17, 0.03), 0.105), min(ball(p, vec3(-0.045, 1.285, 0), 0.135), ball(p, vec3(0.255, 1.245, 0), 0.185)));
    return smin(d, c, 0.05);
  }
  if (uRole == 10) {
    float stem = cone(p, vec3(0, 1.08, 0), vec3(0.01, 1.30, 0), 0.055, 0.042);
    float c = min(leaf(p, vec3(-0.185, 1.43, 0), vec3(0.115, 0.225, 0.062), 0.95), leaf(p, vec3(0.19, 1.455, 0), vec3(0.115, 0.235, 0.062), -0.80));
    return smin(d, smin(stem, c, 0.05), 0.07);
  }
  if (uRole == 11) {
    float c = min(ball(p, vec3(-0.27, 1.10, -0.04), 0.235), min(ball(p, vec3(0.10, 1.235, -0.04), 0.285), ball(p, vec3(0.405, 0.985, -0.04), 0.205)));
    c = min(c, min(ball(p, vec3(-0.475, 0.83, -0.05), 0.175), min(ball(p, vec3(0.515, 0.705, -0.05), 0.145), ball(p, vec3(-0.51, 0.34, -0.03), 0.150))));
    return smin(d, min(c, ball(p, vec3(0.50, 0.33, -0.03), 0.160)), 0.055);
  }
  if (uRole == 12) {
    float c = cone(p, vec3(0, 1.10, 0), vec3(0.02, 1.335, 0), 0.060, 0.052);
    for (int i = 0; i < 5; i++) {
      float a = 0.32 + float(i) * 1.2566;
      vec3 out3 = vec3(cos(a), 0, sin(a));
      c = smin(c, cone(p, vec3(0, 1.10, 0), out3 * 0.40 + vec3(0, 1.075, 0), 0.125, 0.052), 0.03);
    }
    return smin(d, c, 0.035);
  }
  return smin(smin(d, cone(p, vec3(0, 1.18, 0), vec3(0.02, 1.32, 0), 0.05, 0.045), 0.07), ball(p, vec3(0.03, 1.395, 0), 0.095), 0.04);
}

float shoulder() { return uRole == 0 ? 0.45 : uRole == 1 ? 0.49 : uRole == 3 ? 0.51 : uRole == 5 ? 0.555 : uRole == 11 ? 0.53 : uRole == 12 ? 0.53 : 0.475; }
float arm(vec3 p, vec3 elbow, vec3 hand) {
  vec3 s = vec3(shoulder(), 0.55, 0.06);
  return smin(cone(p, s - vec3(0.05, 0, 0), s + elbow, 0.10, 0.092), cone(p, s + elbow, s + hand, 0.092, 0.102), 0.02);
}

// Flat drawings on the front of the body. They become soft inlays that follow its surface.
float curve(vec2 p, float w, float bend) {
  float x = clamp(p.x, -w, w), t = x / w;
  float slope = 2.0 * bend * t / w;
  return length(vec2(p.x - x, (p.y - bend * (t * t - 0.5)) / sqrt(1.0 + slope * slope)));
}
float oval(vec2 p, vec2 r) { float a = length(p / r), b = length(p / (r * r)); return a * (a - 1.0) / max(b, 1e-3); }

float faceY() { return (uRole == 0 ? 0.80 : uRole == 5 || uRole == 12 ? 0.68 : 0.725) + uNod; }
vec2 eyeSpace(vec2 p) {
  vec2 q = p - vec2(uLid.z, faceY() + uLid.w);
  return vec2(abs(q.x) - (uRole == 5 ? 0.215 : 0.195), q.y);
}
float eyes(vec2 p) {
  vec2 e = eyeSpace(p);
  float s = uEyeSize * (uRole == 3 ? 1.18 : 1.0);
  if (uEye == 1) return curve(e, 0.068 * s, 0.040) - 0.019;
  if (uEye == 2) return curve(e, 0.070 * s, -0.070) - 0.022;
  vec2 r = vec2(0.066, 0.083) * s;
  float d = oval(e, r);
  // e.x grows outwards on both sides, so the lids mirror.
  if (uLid.x < 1.0) d = -smin(-d, -(e.y - r.y * (2.0 * uLid.x - 1.0) + e.x * uLid.y) / sqrt(1.0 + uLid.y * uLid.y), 0.02);
  return d;
}
float brows(vec2 p) {
  if (uBrow.x < 0.5) return 1.0;
  vec2 e = eyeSpace(p) - vec2(0.0, uBrow.z);
  e.y += e.x * uBrow.y;
  return curve(e, 0.052, -0.014) - 0.014;
}
float mouth(vec2 p) {
  vec2 q = p - vec2(uLid.z * 0.8, faceY() - 0.115 + uMouth.w + uLid.w * 0.6);
  if (uMouth.x < 0.5) return curve(q, uMouth.y, uMouth.z) - 0.0165;
  if (uMouth.x < 1.5) return oval(q, uMouth.yz);
  float d = oval(q - vec2(0, uMouth.z * 0.35), uMouth.yz);
  return -smin(-d, -(q.y - uMouth.z * 0.35), 0.022);
}
float inlay(float flat2, float shell, float t, float r) {
  vec2 w = vec2(flat2 + r, abs(shell) - t + r);
  return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - r;
}

vec3 pose(vec3 p) {
  p.y /= uSquash;
  p.x -= uLean * p.y * smoothstep(0.0, 0.9, p.y);
  float c = cos(uYaw), s = sin(uYaw);
  // The feet stay where they are, and the body turns.
  return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
}

float clay(vec3 q, out float body) {
  body = torso(q);
  float d = crown(q, body);
  d = smin(d, arm(vec3(-q.x, q.yz), uLeftElbow, uLeftHand), 0.09);
  d = smin(d, arm(q, uRightElbow, uRightHand), 0.09);
  float foot = ellipsoid(vec3(abs(q.x), q.yz), vec3(uRole == 5 ? 0.27 : 0.225, 0.092, 0.27), vec3(0.155, 0.095, 0.205));
  d = smin(d, foot, 0.05);
  return d;
}
/** what: 0 clay, 1 eye, 2 mouth or brow */
float scene(vec3 p, out int what) {
  vec3 q = pose(p);
  float body;
  float d = clay(q, body);
  what = 0;
  if (q.z > 0.0 && abs(body) < 0.12) {
    float e = inlay(eyes(q.xy), body, 0.026, 0.022);
    if (e < d) { d = e; what = 1; }
    float m = min(inlay(mouth(q.xy), body, 0.010, 0.008), inlay(brows(q.xy), body, 0.014, 0.012));
    if (m < d) { d = m; what = 2; }
  }
  return d * min(1.0, uSquash);
}
float scene(vec3 p) { int unused; return scene(p, unused); }

vec3 normalAt(vec3 p) {
  const vec2 k = vec2(1, -1); const float h = 0.0012;
  return normalize(k.xyy * scene(p + k.xyy * h) + k.yyx * scene(p + k.yyx * h) + k.yxy * scene(p + k.yxy * h) + k.xxx * scene(p + k.xxx * h));
}

float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
/** Traces of hands: wide soft dents, and a very fine grain. */
vec3 handmade(vec3 p, vec3 n) {
  const vec2 h = vec2(0.02, 0);
  #define DENT(q) (noise((q) * 5.5) * 0.0085 + noise((q) * 42.0) * 0.0007)
  vec3 g = vec3(DENT(p + h.xyy) - DENT(p - h.xyy), DENT(p + h.yxy) - DENT(p - h.yxy), DENT(p + h.yyx) - DENT(p - h.yyx)) / (2.0 * h.x);
  return normalize(n - (g - n * dot(g, n)));
}

float lobe(vec3 d, vec3 to, float from, float full) { return smoothstep(from, full, dot(d, normalize(to))); }
/** The studio: a big soft box in front on the left, a fill, two strips behind, and bright walls. */
vec3 studio(vec3 d) {
  vec3 c = mix(vec3(0.24, 0.24, 0.27), vec3(0.42, 0.44, 0.50), smoothstep(-0.2, 1.0, d.y));
  c += vec3(1.0, 0.965, 0.92) * 6.2 * lobe(d, vec3(-0.72, 0.80, 0.52), 0.74, 0.92);
  c += vec3(0.86, 0.92, 1.0) * 0.45 * lobe(d, vec3(0.9, 0.25, 0.55), 0.45, 0.95);
  c += vec3(1.0, 0.98, 1.0) * 3.4 * lobe(d, vec3(0.85, 0.55, -0.75), 0.80, 0.93);
  c += vec3(0.92, 0.95, 1.0) * 2.2 * lobe(d, vec3(-0.9, 0.35, -0.75), 0.82, 0.94);
  return c;
}
vec3 around(vec3 p, vec3 d) {
  if (d.y < -0.001) {
    // A bright floor that nobody sees, with the creature's own soft shade on it.
    vec2 at = p.xz + d.xz * (p.y / -d.y);
    return vec3(0.72, 0.69, 0.68) * mix(0.34, 0.95, smoothstep(0.25, 1.3, length(at)));
  }
  return studio(d);
}

bool march(vec3 o, vec3 d, out vec3 p) {
  // Everything is inside this ball.
  vec3 c = o - vec3(0, 0.86, 0);
  float b = dot(c, d), h = b * b - dot(c, c) + 1.15 * 1.15;
  if (h < 0.0) return false;
  h = sqrt(h);
  float t = max(0.0, -b - h), end = -b + h;
  for (int i = 0; i < 110 && t < end; i++) {
    p = o + d * t;
    float s = scene(p);
    if (s < 0.0006) return true;
    t += s * 0.88;
  }
  return false;
}

vec3 light(vec3 o, vec3 d, out float hit) {
  vec3 seen = vec3(0), left = vec3(1);
  hit = 0.0;
  for (int bounce = 0; bounce < 5; bounce++) {
    vec3 p;
    if (!march(o, d, p)) { if (bounce > 0) seen += left * min(around(o, d), 8.0); break; }
    if (bounce == 0) hit = 1.0;
    int what; scene(p, what);
    vec3 n = normalAt(p);
    vec4 u = random();
    vec3 q = pose(p);
    if (what == 1) {
      // A small light painted into each eye, on the same side as the soft box.
      vec2 e = q.xy - vec2(uLid.z, faceY() + uLid.w);
      e.x = e.x - sign(e.x) * (uRole == 5 ? 0.215 : 0.195);
      float s = uEyeSize * (uRole == 3 ? 1.18 : 1.0);
      if (uEye == 0 && length(e - vec2(-0.021, uLid.x < 1.0 ? 0.0 : 0.032) * s) < 0.0215 * s) { seen += left * 0.95; break; }
      float f = 0.04 + 0.96 * pow(1.0 - max(0.0, -dot(n, d)), 5.0);
      if (u.x < 0.5) { left *= 2.0 * f * 0.28; d = normalize(reflect(d, n) + 0.10 * onSphere(u.yz)); if (dot(d, n) < 0.0) break; }
      else { left *= 2.0 * vec3(0.006, 0.005, 0.007); d = normalize(n + onSphere(u.yz) * 0.999); }
      o = p + n * 0.003;
      continue;
    }
    vec3 color = uClay;
    if (what == 2) color = vec3(0.060, 0.022, 0.026);
    else {
      n = handmade(q, n);
      vec2 cheek = vec2(abs(q.x - uLid.z * 0.7) - 0.325, q.y - faceY() + 0.105);
      float blush = q.z > 0.0 ? exp(-dot(cheek, cheek) / 0.0052) : 0.0;
      color = mix(color, color * vec3(1.0, 0.60, 0.62) + vec3(0.13, 0.0, 0.01), 0.52 * blush);
    }
    float f = 0.035 + 0.5 * pow(1.0 - max(0.0, -dot(n, d)), 5.0);
    float pick = 0.18;
    if (u.x < pick) {
      // A weak and very wide sheen, never a gloss.
      left *= f * 0.55 / pick;
      d = normalize(reflect(d, n) + 0.75 * onSphere(u.yz));
      if (dot(d, n) < 0.0) break;
      o = p + n * 0.003;
      continue;
    }
    left *= (1.0 - f * 0.55) / (1.0 - pick);
    if (what == 0 && u.w < 0.5) {
      // Light wanders a little inside the clay and leaves somewhere near.
      vec4 v = random();
      vec3 inside = p - n * 0.05 + onSphere(v.xy) * 0.085 * v.z;
      for (int i = 0; i < 3; i++) inside -= normalAt(inside) * scene(inside);
      int there; float off = scene(inside, there);
      if (there == 0 && abs(off) < 0.01) { p = inside; n = normalAt(p); color = pow(color, vec3(0.93)); }
    }
    left *= color;
    d = normalize(n + onSphere(u.yz) * 0.999);
    o = p + n * 0.003;
  }
  return seen;
}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  seed = uvec4(at, uPass, 77);
  random(); random();
  vec4 sum = uPass == 0 ? vec4(0) : texelFetch(uBefore, at, 0);
  const vec3 eye = vec3(0, 1.68, 9.0), target = vec3(0, 0.775, 0);
  vec3 z = normalize(eye - target), x = normalize(cross(vec3(0, 1, 0), z)), y = cross(z, x);
  for (int i = 0; i < uSamples; i++) {
    vec2 uv = (gl_FragCoord.xy + random().xy - 0.5) / uSize - 0.5;
    vec3 on = target + x * uv.x * 2.0 + y * uv.y * 2.0;
    float hit;
    vec3 c = light(eye, normalize(on - eye), hit);
    sum += vec4(c * hit, hit);
  }
  result = sum;
}
