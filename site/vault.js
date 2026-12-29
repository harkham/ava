// The door of the vault, in the section on security: brushed metal in the night, lit by its own ring and by the sign of
// Ava. It swings shut, a cam pushes its six bolts into the frame, then each bolt lights up in blue next to the text that
// explains it. WebGL 2 without a library: the shapes are turned and cut here, once, and one shadow map gives them their
// weight. What the page does with it is in locks.js.
//
// createVault() returns null when WebGL 2 is missing.

import { frames } from './frames.js';
import { clamp, mix } from './hive.js';

/** Where the bolts are, in degrees, in the order of the texts: on the left from top to bottom, then on the right. */
export const BOLTS = [120, 180, 240, 60, 0, 300];

const TURN = Math.PI / 180;
const smooth = (t) => t * t * (3 - 2 * t);
const ease = (t) => 1 - (1 - t) ** 3;

// ---- The measures. The axis of the door is z, towards the visitor, and the front of the frame is just above 0.

/** The outside of the frame: what the page asks to see. */
const EDGE = 1.86;
/** How far the wall is lit. */
const LIT = 3.3;
/** The axis of the hinge. */
const HINGE = [-1.98, 0.02];
const OPEN = 62 * TURN;
/** The cam turns by this angle, and its rods push the bolts: from RADIUS to the foot of the bolt, a rod of length ROD. */
const CAM = 38 * TURN;
const RADIUS = 0.47;
const ROD = 0.33;
const foot = (angle) => RADIUS * Math.cos(angle) + Math.sqrt(ROD ** 2 - (RADIUS * Math.sin(angle)) ** 2);

// What each surface is made of, for the shader.
const PLATE = 0;
const VIOLET = 1;
const STEEL = 2;
const RING = 3;
const SIGN = 4; // and 5 for the blue stroke
const DARK = 6;
const WALL = 7;
const DIAL = 8;
const TUNNEL = 9;
const SOCKET = 10;

// ---- The shapes

/** A line with rounded corners: its points and, for each, the direction it faces (on the left of the way it goes). */
function rounded(points, radius, closed = false) {
  const n = points.length;
  const line = [];
  const side = (a, b) => {
    const [x, y] = [b[0] - a[0], b[1] - a[1]];
    const l = Math.hypot(x, y);
    return { along: [x / l, y / l], faces: [-y / l, x / l], length: l };
  };
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (!closed && (i === 0 || i === n - 1)) {
      const s = i === 0 ? side(p, points[1]) : side(points[n - 2], p);
      line.push([...p.slice(0, 2), ...s.faces]);
      continue;
    }
    const a = side(points[(i + n - 1) % n], p);
    const b = side(p, points[(i + 1) % n]);
    const cut = Math.min(p[2] ?? radius, a.length * 0.48, b.length * 0.48);
    const [from, to] = [[p[0] - a.along[0] * cut, p[1] - a.along[1] * cut], [p[0] + b.along[0] * cut, p[1] + b.along[1] * cut]];
    // A sharp corner needs no more than its two sides.
    const steps = cut > 0 ? 4 : 1;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const at = (j) => (1 - t) ** 2 * from[j] + 2 * t * (1 - t) * p[j] + t * t * to[j];
      const f = [mix(a.faces[0], b.faces[0], t), mix(a.faces[1], b.faces[1], t)];
      const l = Math.hypot(...f) || 1;
      line.push([at(0), at(1), f[0] / l, f[1] / l]);
    }
  }
  if (closed) line.push(line[0]);
  return line;
}

const quad = (out, a, b, c, d) => out.push(...a, ...b, ...c, ...a, ...c, ...d);

/** A shape turned around z, from its outline [distance to the axis, height]. */
function turned(outline, radius = 0.012, sides = 128) {
  const line = rounded(outline, radius);
  const out = [];
  const at = ([r, z, nr, nz], j) => {
    const a = (j / sides) * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a), z, nr * Math.cos(a), nr * Math.sin(a), nz];
  };
  for (let i = 1; i < line.length; i++) for (let j = 0; j < sides; j++) quad(out, at(line[i - 1], j), at(line[i], j), at(line[i], j + 1), at(line[i - 1], j + 1));
  return out;
}

/** A flat shape (clockwise, without a hollow) cut from z = low to z = high, its edges and corners softened. */
function cut(shape, low, high, corner = 0.03, soft = 0.014) {
  const line = rounded(shape, corner, true);
  const edge = rounded([[-0.2, high], [0, high], [0, low]], soft);
  const out = [];
  const at = ([x, y, nx, ny], [inside, z, side, front]) => [x + nx * Math.max(inside, -soft), y + ny * Math.max(inside, -soft), z, nx * side, ny * side, front];
  for (let i = 1; i < line.length; i++) for (let k = 2; k < edge.length; k++) quad(out, at(line[i - 1], edge[k - 1]), at(line[i], edge[k - 1]), at(line[i], edge[k]), at(line[i - 1], edge[k]));
  const middle = [0, 1].map((k) => shape.reduce((sum, p) => sum + p[k], 0) / shape.length);
  for (let i = 1; i < line.length; i++) out.push(...middle, high, 0, 0, 1, ...at(line[i - 1], edge[1]), ...at(line[i], edge[1]));
  return out;
}
const block = (x0, x1, half) => [[x0, half], [x1, half], [x1, -half], [x0, -half]];

const identity = (p) => p;
/** Lays a shape turned around z along x. */
const lying = ([x, y, z]) => [z, y, -x];
const around = (angle, next = identity) => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return (p, direction) => {
    const [x, y, z] = next(p, direction);
    return [x * c - y * s, x * s + y * c, z];
  };
};
const moved = (dx, dy, dz, next = identity) => (p, direction) => {
  const [x, y, z] = next(p, direction);
  return direction ? [x, y, z] : [x + dx, y + dy, z + dz];
};

/** Shapes gathered in one list of vertices: position, direction, matter. */
function solid(parts) {
  const out = new Float32Array(parts.reduce((sum, [vertices]) => sum + (vertices.length / 6) * 7, 0));
  let o = 0;
  for (const [vertices, matter, place = identity] of parts) {
    for (let i = 0; i < vertices.length; i += 6, o += 7) {
      out.set(place([vertices[i], vertices[i + 1], vertices[i + 2]], false), o);
      out.set(place([vertices[i + 3], vertices[i + 4], vertices[i + 5]], true), o + 3);
      out[o + 6] = matter;
    }
  }
  return out;
}

function shapes() {
  const six = BOLTS.map((_, i) => i * 60 * TURN);

  const frame = solid([
    [turned([[EDGE - 0.02, -0.012], [LIT, -0.012]], 0, 96), WALL],
    [turned([[1.15, -1.5], [1.15, -0.46], [1.25, -0.46], [1.25, -0.2], [1.335, -0.2], [1.335, 0.1], [1.715, 0.1], [1.715, 0.052]], 0.016), PLATE],
    [turned([[1.715, 0.056], [1.75, 0.056]], 0), RING],
    [turned([[1.75, 0.052], [1.75, 0.1], [EDGE, 0.1], [EDGE, -0.02]], 0.02), PLATE],
    [turned([[0, -3.2], [1.15, -3.2], [1.15, -1.5]], 0, 64), TUNNEL],
    ...six.flatMap((a) => [
      // The bolt goes into this block, through a collar.
      [cut([[1.4, 0.16], [1.6, 0.19], [1.665, 0.125], [1.665, -0.125], [1.6, -0.19], [1.4, -0.16]], 0.09, 0.4, 0.02, 0.02), SOCKET, around(a)],
      [turned([[0.092, 1.4], [0.092, 1.372], [0.128, 1.372], [0.128, 1.42]].reverse(), 0.008, 40), STEEL, around(a, moved(0, 0, 0.235, lying))],
      // Two screws hold it, and one holds the frame between two blocks.
      ...[-1, 1].map((s) => [screw(0.024), STEEL, around(a, moved(1.6, s * 0.115, 0.4))]),
      [screw(0.036), STEEL, around(a + 30 * TURN, moved(1.52, 0, 0.1))],
      [screw(0.026), STEEL, around(a + 18 * TURN, moved(1.4, 0, 0.1))],
      [screw(0.026), STEEL, around(a + 42 * TURN, moved(1.4, 0, 0.1))],
    ]),
    // The hinge: what the wall holds of it.
    ...[-1, 1].flatMap((s) => [
      [turned([[0, 0.12], [0.085, 0.12], [0.085, -0.12], [0, -0.12]], 0.014, 40), VIOLET, moved(HINGE[0], s * 0.62, HINGE[1] + 0.16, ([x, y, z]) => [x, z, -y])],
    ]),
  ]);

  const door = solid([
    // From the middle to the edge, then back along the steps that fit the frame.
    [turned([[0, 0.05], [0.66, 0.05], [0.69, 0.02], [1.14, 0.02], [1.17, 0.07], [1.315, 0.07], [1.315, -0.18], [1.235, -0.18], [1.235, -0.44], [1.13, -0.44], [1.13, -0.66], [0, -0.66]], 0.014), PLATE],
    ...six.flatMap((a) => [
      // Two guides hold each bolt.
      [cut(block(0.9, 0.99, 0.15), 0, 0.345, 0.022, 0.018), VIOLET, around(a)],
      [cut(block(1.1, 1.19, 0.15), 0, 0.345, 0.022, 0.018), VIOLET, around(a)],
      ...[-1, 1].flatMap((s) => [
        [screw(0.02), STEEL, around(a, moved(0.945, s * 0.112, 0.345))],
        [screw(0.02), STEEL, around(a, moved(1.145, s * 0.112, 0.345))],
      ]),
      [screw(0.03), STEEL, around(a + 30 * TURN, moved(1.24, 0, 0.07))],
      [screw(0.022), STEEL, around(a + 15 * TURN, moved(1.24, 0, 0.07))],
      [screw(0.022), STEEL, around(a + 45 * TURN, moved(1.24, 0, 0.07))],
      // A plate cut into the face between two bolts.
      [cut([[0.8, 0.13], [1.06, 0.24], [1.06, -0.24], [0.8, -0.13]], 0.0, 0.055, 0.04, 0.012), PLATE, around(a + 30 * TURN)],
    ]),
    // The middle, where the sign is, and the arms of the hinge.
    [turned([[0, 0.2], [0.3, 0.2], [0.325, 0.27], [0.345, 0.27], [0.345, 0.05]], 0.01, 96), DARK],
    ...[-1, 1].flatMap((s) => [
      [cut([[HINGE[0], s * 0.62 + 0.085], [-1.02, s * 0.62 + 0.06], [-1.02, s * 0.62 - 0.06], [HINGE[0], s * 0.62 - 0.085]], 0.1, 0.27, 0.03, 0.02), PLATE],
      [turned([[0, 0.24], [0.075, 0.24], [0.075, -0.24], [0, -0.24]], 0.014, 40), STEEL, moved(HINGE[0], s * 0.62, HINGE[1] + 0.16, ([x, y, z]) => [x, z, -y])],
    ]),
    // The three strokes of the logo.
    ...[
      [[[0, 27], [10, 5], [15, 5], [5, 27]], SIGN],
      [[[10, 5], [15, 5], [24, 27], [19, 27]], SIGN],
      [[[19, 27], [27, 5], [32, 5], [24, 27]], SIGN + 1],
    ].map(([stroke, matter], i) => [cut(stroke.map(([x, y]) => [(x - 16) * 0.0148, (16 - y) * 0.0148]), 0.19, 0.255 - (i === 1 ? 0.012 : 0), 0.002, 0.006), matter]),
  ]);

  const cam = solid([
    [turned([[0.4, 0.05], [0.4, 0.15], [0.545, 0.15], [0.545, 0.05]], 0.016, 96), VIOLET],
    ...six.map((a) => [turned([[0, 0.262], [0.036, 0.262], [0.036, 0.14]], 0.008, 28), STEEL, around(a, moved(RADIUS, 0, 0))]),
  ]);
  const dial = solid([[turned([[0.345, 0.05], [0.345, 0.235], [0.392, 0.215], [0.392, 0.05]], 0.008, 128), DIAL]]);
  // From its foot (0) to its end. The head that goes into the frame is thinner: the light shows how far it went in.
  const bolt = solid([
    [turned([[0, 0.72], [0.066, 0.72], [0.082, 0.7], [0.082, 0.02], [0.07, 0], [0, 0]], 0.01, 44), STEEL, moved(0, 0, 0.235, lying)],
    [turned([[0.082, 0.085], [0.096, 0.085], [0.096, 0.035], [0.082, 0.035]], 0.005, 44), VIOLET, moved(0, 0, 0.235, lying)],
  ]);
  const end = (x, start) => Array.from({ length: 9 }, (_, k) => (start - (k * 180) / 8) * TURN).map((a) => [x + 0.048 * Math.cos(a), 0.048 * Math.sin(a)]);
  const rod = solid([[cut([...end(0, 270), ...end(ROD, 90)], 0.165, 0.215, 0, 0.01), STEEL]]);
  return { frame, door, cam, dial, bolt, rod };
}

/** The head of a screw, with its hollow. */
const screw = (radius) => turned([[0, 0.002], [radius * 0.56, 0.022], [radius * 0.86, 0.022], [radius, 0.014], [radius, -0.01]], 0, 16);

// ---- The shaders

const VERTEX = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aMatter;
uniform mat4 uModel, uCamera, uSunCamera;
out vec3 vWorld, vLocal, vNormal, vLocalNormal; out vec4 vSun;
flat out int vMatter;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz; vLocal = aPos; vLocalNormal = aNormal;
  vNormal = mat3(uModel) * aNormal;
  vMatter = int(aMatter + 0.5);
  vSun = uSunCamera * vec4(vWorld + vNormal * 0.012, 1.0);
  gl_Position = uCamera * world;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vWorld, vLocal, vNormal, vLocalNormal; in vec4 vSun;
flat in int vMatter;
uniform sampler2DShadow uShadows;
uniform mat4 uModel;
uniform vec3 uEye, uSunDir;
uniform float uSign, uRing, uInside, uWave, uWaveAt, uSweep;
uniform float uHeld[6];       // how much each bolt shines, by its place around the door (0: on the right, then upwards)
uniform float uBolt;          // the bolt that is drawn, or -1
out vec4 color;

const float PI = 3.14159265;
const vec3 VIOLET = vec3(0.47, 0.35, 1.0), BLUE = vec3(0.13, 0.52, 1.0);

float random(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

/** The room the metal reflects: a large violet light above on the left, a thin blue one on the right, and the night. */
vec3 room(vec3 d, float rough) {
  float soft = 0.05 + rough * 0.55;
  vec3 c = mix(vec3(0.006, 0.006, 0.020), vec3(0.050, 0.045, 0.150), smoothstep(-0.7, 0.9, d.y));
  float a = dot(d, normalize(vec3(-0.62, 0.62, 0.48)));
  c += vec3(0.66, 0.56, 1.0) * 1.25 * smoothstep(0.80 - soft, 0.86 + soft, a);
  float strip = 1.0 - smoothstep(0.05, 0.10 + soft * 0.8, abs(dot(d, normalize(vec3(0.62, 0.0, -0.78)))));
  c += vec3(0.24, 0.58, 1.0) * 0.95 * strip * step(0.0, d.x) * smoothstep(-0.9, 0.3, d.y);
  // A light that crosses the metal from time to time.
  float sweep = 1.0 - smoothstep(0.02, 0.10 + soft * 0.5, abs(dot(d, normalize(vec3(1.0, 0.35, 0.0))) - uSweep));
  c += vec3(0.80, 0.78, 1.0) * 0.55 * sweep * step(0.0, d.z);
  return c;
}

float held(float angle) {
  // The bolt nearest to this angle.
  int i = int(mod(floor(angle / (PI / 3.0) + 0.5), 6.0));
  return uHeld[i];
}

float shadow() {
  vec3 p = vSun.xyz * 0.5 + 0.5;
  if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
  // The same few places turned from one pixel to the next, by an even noise: soft, without grain.
  float sum = 0.0, turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831;
  for (int i = 0; i < 16; i++) {
    float r = sqrt((float(i) + 0.5) / 16.0) * 0.0058, a = turn + float(i) * 2.39996;
    sum += texture(uShadows, vec3(p.xy + r * vec2(cos(a), sin(a)), p.z - 0.0012));
  }
  return sum / 16.0;
}

/** Metal brushed in circles gives a light back in two opposite rays, like a disc. */
float rays(vec3 light, vec3 v, vec3 grain, float tight) {
  float a = dot(normalize(light + v), grain);
  return pow(max(1.0 - a * a, 0.0), tight);
}

/** A light in a point: what the metal gives back of it. */
vec3 lamp(vec3 at, vec3 light, vec3 n, vec3 v, vec3 metal, float rough) {
  vec3 to = at - vWorld;
  float d2 = dot(to, to);
  vec3 l = to / sqrt(d2), h = normalize(l + v);
  float facing = max(dot(n, l), 0.0), power = 2.0 / (rough * rough + 0.004);
  float shine = pow(max(dot(n, h), 0.0), power) * (power + 2.0) * 0.06;
  return light * metal * (facing * 0.42 + shine * facing) / (0.03 + d2);
}

void main() {
  vec3 n = normalize(vNormal), v = normalize(uEye - vWorld);
  float r = length(vLocal.xy), angle = atan(vLocal.y, vLocal.x), pixel = fwidth(r) + 1e-5;
  float around = atan(vWorld.y, vWorld.x), far = length(vWorld.xy);
  float ring = smoothstep(0.0, 0.25, uRing * 3.4 - abs(mod(around + PI * 1.5, PI * 2.0) - PI));
  float wave = uWave * exp(-pow((acos(clamp(cos(around - uWaveAt), -1.0, 1.0)) - (1.0 - uWave) * 3.4) * 3.0, 2.0));

  // Light itself: the sign, the ring, and what is behind the door.
  if (vMatter == ${SIGN} || vMatter == ${SIGN + 1}) {
    bool blue = vMatter == ${SIGN + 1};
    float high = clamp((vLocal.y + 0.163) / 0.326, 0.0, 1.0);
    vec3 c = blue ? mix(vec3(0.05, 0.30, 0.98), vec3(0.24, 0.66, 1.0), high) : mix(vec3(0.25, 0.13, 0.86), vec3(0.56, 0.43, 1.0), high);
    c *= vLocalNormal.z > 0.5 ? 1.0 : 0.42;
    color = vec4(pow(mix(c * 0.05, c, uSign), vec3(1.0 / 2.2)), 1.0);
    return;
  }
  if (vMatter == ${RING}) {
    vec3 c = mix(VIOLET, BLUE, smoothstep(-0.8, 0.8, vWorld.x / ${EDGE.toFixed(2)}));
    float near = smoothstep(0.26, 0.0, abs(mod(around + PI / 6.0, PI / 3.0) - PI / 6.0));
    c = mix(c, BLUE * 1.3 + 0.12, held(around) * near) * ring + wave * vec3(0.55, 0.85, 1.0) * 1.2;
    color = vec4(pow(vec3(0.006, 0.006, 0.02) + c * 0.85, vec3(1.0 / 2.2)), 1.0);
    return;
  }
  if (vMatter == ${TUNNEL}) {
    float deep = -vLocal.z;
    float hoops = pow(0.5 + 0.5 * cos((deep - 1.75) * 12.0), 14.0) * step(deep, 3.1);
    vec3 c = mix(VIOLET, BLUE, smoothstep(1.5, 3.2, deep)) * (0.07 + 0.9 * hoops) + step(3.19, deep) * mix(vec3(0.55, 0.62, 1.0), VIOLET * 0.4, smoothstep(0.0, 1.15, r));
    color = vec4(pow(c * uInside, vec3(1.0 / 2.2)), 1.0);
    return;
  }

  // The metal: its color, how rough it is, and the way it was brushed.
  vec3 metal = vec3(0.082, 0.080, 0.185);
  float rough = 0.42, brushed = 0.0, dark = 1.0;
  vec3 grain = mat3(uModel) * vec3(-sin(angle), cos(angle), 0.0);
  bool flatFace = vLocalNormal.z > 0.9;
  if (vMatter == ${PLATE}) {
    brushed = flatFace ? 0.82 : 0.3;
    if (flatFace) metal *= 0.90 + 0.20 * random(vec2(floor(r * 260.0), 1.0)) * smoothstep(0.004, 0.001, pixel);
  } else if (vMatter == ${VIOLET}) { metal = vec3(0.230, 0.180, 0.620); rough = 0.32; }
  else if (vMatter == ${SOCKET}) { metal = mix(vec3(0.165, 0.145, 0.430), vec3(0.10, 0.36, 0.86), 0.8 * held(around)); rough = 0.34; }
  else if (vMatter == ${STEEL}) { metal = vec3(0.560, 0.590, 0.820); rough = 0.22; }
  else if (vMatter == ${DARK}) { metal = vec3(0.030, 0.030, 0.085); rough = 0.30; brushed = flatFace ? 0.7 : 0.0; }
  else if (vMatter == ${DIAL}) {
    metal = vec3(0.420, 0.400, 0.780); rough = 0.3; brushed = 0.4;
    // The marks of the dial: one in five is longer.
    float turnOf = angle / (2.0 * PI) * 60.0, mark = abs(fract(turnOf + 0.5) - 0.5), wide = pixel / r * 9.55;
    if (wide < 1.0) metal *= mix(1.0, 0.10, (1.0 - smoothstep(0.13, 0.13 + wide, mark)) * step(mod(floor(turnOf + 0.5), 5.0) < 0.5 ? 0.346 : 0.366, r));
  } else if (vMatter == ${WALL}) {
    metal = vec3(0.026, 0.027, 0.068); rough = 0.62;
    float seam = min(abs(far - 2.1), abs(mod(around, PI / 3.0) - PI / 6.0) * far + step(far, 2.1) * 9.0);
    metal *= 0.25 + 0.75 * smoothstep(0.006, 0.006 + pixel * 1.5, seam);
    // The foot of the frame keeps its light to itself.
    dark *= 0.35 + 0.65 * smoothstep(${EDGE.toFixed(2)}, 2.25, far);
  }

  vec3 bent = n;
  if (brushed > 0.0) {
    vec3 across = normalize(cross(cross(grain, v), grain));
    bent = normalize(mix(n, across, brushed * 0.55));
  }
  vec3 mirror = reflect(-v, bent);
  float edge = pow(1.0 - max(dot(n, v), 0.0), 5.0);
  float lit = shadow();
  // What is close to something else gets less of the room: the shadow, softer, stands for it.
  float shade = dark * mix(0.45, 1.0, lit);

  vec3 c = room(mirror, rough) * mix(metal, vec3(1.0), edge * 0.35) * (vMatter == ${WALL} ? 0.35 : brushed > 0.5 ? 0.8 : 1.35) * shade;
  c += room(n, 1.0) * metal * 0.38 * shade;
  float facing = max(dot(n, uSunDir), 0.0);
  vec3 h = normalize(uSunDir + v);
  float power = 2.0 / (rough * rough + 0.004);
  c += metal * vec3(0.86, 0.82, 1.0) * lit * facing * ((brushed > 0.5 ? 0.24 : 0.42) + pow(max(dot(bent, h), 0.0), power) * (power + 2.0) * 0.045) * dark;

  if (brushed > 0.5) {
    // Each groove of the lathe shines a little more or less than the next.
    float groove = mix(0.8, 0.55 + 0.5 * random(vec2(floor(r * 210.0), 3.0)), smoothstep(0.006, 0.002, pixel));
    c += metal * dark * groove * (vec3(0.74, 0.62, 1.0) * 4.6 * lit * rays(uSunDir, v, grain, 46.0) + vec3(0.20, 0.50, 1.0) * 3.2 * mix(0.4, 1.0, lit) * rays(normalize(vec3(0.86, -0.18, 0.5)), v, grain, 80.0));
  }

  // The ring lights what is near it, and the sign the middle of the door.
  vec3 onRing = vec3(normalize(vWorld.xy + 1e-5) * 1.73, 0.13);
  vec3 ringColor = mix(VIOLET, BLUE, smoothstep(-0.8, 0.8, vWorld.x / ${EDGE.toFixed(2)}));
  if (vMatter == ${WALL}) c += (ringColor * ring + wave) * (metal * 2.2 + 0.006) * 0.20 / (0.05 + pow(far - 1.80, 2.0) * 3.0);
  else c += lamp(onRing, (ringColor * ring + wave) * 0.10, n, v, metal + 0.03, rough + 0.15);
  c += lamp((uModel * vec4(-0.08, 0.0, 0.42, 1.0)).xyz, VIOLET * uSign * 0.16, n, v, metal + 0.02, rough + 0.1) * lit;
  c += lamp((uModel * vec4(0.17, 0.0, 0.42, 1.0)).xyz, BLUE * uSign * 0.10, n, v, metal + 0.02, rough + 0.1) * lit;
  c += lamp(vec3(0.0, 0.0, -0.9), (VIOLET + BLUE) * 1.5 * uInside, n, v, metal + 0.05, 0.5);

  // A bolt that holds: blue runs in the steel.
  if (uBolt >= 0.0 && vMatter == ${STEEL}) c += BLUE * uHeld[int(uBolt)] * (0.10 + 0.55 * pow(clamp(dot(n, v), 0.0, 1.0), 2.0)) * smoothstep(0.0, 0.75, vLocal.x + 0.1);
  if (vMatter == ${SOCKET}) c += BLUE * held(around) * 0.10;

  c = 1.0 - exp(-c * 1.65);
  float gone = vMatter == ${WALL} ? smoothstep(${LIT.toFixed(1)}, 1.9, far) : 1.0;
  color = vec4(pow(c, vec3(1.0 / 2.2)) + (random(gl_FragCoord.xy) - 0.5) / 140.0, 1.0) * gone;
}`;

const SHADOW_VERTEX = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uModel, uSunCamera;
void main() { gl_Position = uSunCamera * uModel * vec4(aPos, 1.0); }`;
const SHADOW_FRAGMENT = `#version 300 es
precision mediump float;
void main() {}`;

// The light in the air: around the ring and the sign, added over everything.
const AIR_VERTEX = `#version 300 es
layout(location=0) in vec2 aAt;
uniform mat4 uCamera;
out vec2 vAt;
void main() { vAt = aAt * 3.4; gl_Position = uCamera * vec4(vAt, 0.12, 1.0); }`;
const AIR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt; out vec4 color;
uniform float uSign, uRing, uWave, uWaveAt, uInside;
const vec3 VIOLET = vec3(0.52, 0.40, 1.0), BLUE = vec3(0.16, 0.42, 1.0);
void main() {
  float r = length(vAt), around = atan(vAt.y, vAt.x), d = abs(r - 1.73);
  float ring = smoothstep(0.0, 0.25, uRing * 3.4 - abs(mod(around + 4.712389, 6.2831853) - 3.14159265));
  float wave = uWave * exp(-pow((acos(clamp(cos(around - uWaveAt), -1.0, 1.0)) - (1.0 - uWave) * 3.4) * 3.0, 2.0));
  vec3 c = mix(VIOLET, BLUE, smoothstep(-1.5, 1.5, vAt.x)) * ring * (0.0011 / (0.0035 + d * d) + 0.075 * exp(-d * 2.8));
  c += vec3(0.6, 0.78, 1.0) * wave * (0.0030 / (0.006 + d * d));
  float s = length(vAt * vec2(0.9, 1.0));
  c += mix(VIOLET, BLUE, smoothstep(-0.12, 0.2, vAt.x)) * uSign * 0.13 * exp(-s * s * 7.0);
  c += VIOLET * uInside * 0.24 * exp(-pow(r / 1.3, 4.0));
  color = vec4(c * smoothstep(3.4, 2.2, r), 0.0);
}`;


// ---- The little mathematics of the cameras (column by column, as WebGL reads it)

export const multiply = (a, b) => {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) m[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return m;
};
export const unit = (a) => a.map((v) => v / Math.hypot(...a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** From the world to an eye that looks along -back. */
export function looking(eye, back) {
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  return new Float32Array([right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, -dot(right, eye), -dot(up, eye), -dot(back, eye), 1]);
}
const turnZ = (a, x = 0, y = 0) => new Float32Array([Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, x, y, 0, 1]);

const SUN = unit([-0.52, 0.66, 0.78]);
const SUN_CAMERA = multiply(new Float32Array([1 / 2.9, 0, 0, 0, 0, 1 / 2.9, 0, 0, 0, 0, -1 / 5, 0, 0, 0, 0, 1]), looking([0, 0, 0], SUN));
const SHADOWS = 1536;
const DISTANCE = 8.6;

export function createVault(canvas, { maxDensity = 1.6 } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!gl) return null;

  const program = (vertex, fragment) => {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
    const places = new Map();
    return { p, at: (name) => places.get(name) ?? (places.set(name, gl.getUniformLocation(p, name)), places.get(name)) };
  };
  const buffer = (data, sizes, usage = gl.STATIC_DRAW) => {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    const stride = sizes.reduce((a, b) => a + b);
    let offset = 0;
    sizes.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offset * 4);
      offset += size;
    });
    return { array, vertices, count: data.length / stride };
  };

  const solids = shapes();
  let metal, shade, air, parts, square, shadows, shadowFrame;
  const prepare = () => {
    metal = program(VERTEX, FRAGMENT);
    shade = program(SHADOW_VERTEX, SHADOW_FRAGMENT);
    air = program(AIR_VERTEX, AIR_FRAGMENT);
    parts = Object.fromEntries(Object.entries(solids).map(([name, data]) => [name, buffer(data, [3, 3, 1])]));
    square = buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), [2]);
    shadows = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadows);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOWS, SHADOWS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    shadowFrame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadows, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  prepare();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => (prepare(), draw()));

  const loop = frames((dt) => (step(dt), draw()));
  let time = 0;
  /** Since when the door closes, or null before that. */
  let closing = null;
  /** Since when it opens, when it is asked to close again. */
  let opening = null;
  let lands = null;
  let waits = [];
  const now = { yaw: 0, rise: 0, knock: 0, landed: null, wave: 0, waveAt: 0 };
  const wanted = { yaw: 0, rise: 0 };
  const held = new Float32Array(6);
  const kept = new Float32Array(6);
  // What closing has reached, all from 0 to 1.
  const state = { shut: 0, dial: 0, bolts: 0, ring: 0, sign: 0 };

  const vault = {
    /** Where the middle of the door is on the canvas, and how far its frame goes, in CSS pixels. */
    frame: { x: 0, y: 0, radius: 200 },
    /** Swings shut, then locks. Already shut, it first opens again. Resolved when the six bolts are in. */
    close() {
      if (state.shut === 1) opening = time;
      else closing = time;
      held.fill(0);
      kept.fill(0);
      return new Promise((done) => (lands = done));
    },
    /** One bolt shines, and its light runs along the ring. */
    light(index) {
      kept.fill(0);
      kept[(BOLTS[index] / 60) % 6] = 2.4;
      Object.assign(now, { wave: 0.8, waveAt: BOLTS[index] * TURN });
    },
    /** So many seconds later. The time of the scene stops when nobody sees it. */
    after: (seconds) => new Promise((done) => waits.push({ until: time + seconds, done })),
    /** The pointer, from -1 to 1: the door turns a little towards it. */
    look(x, y) {
      wanted.yaw = x * 0.16;
      wanted.rise = y * 0.1;
    },
    start: loop.start,
    stop: loop.stop,
    /** Closed and lit, without movement. site/images/vault.webp, shown without WebGL, is this picture. */
    settle() {
      Object.assign(state, { shut: 1, dial: 1, bolts: 1, ring: 1, sign: 1 });
      held.fill(0.35);
      draw();
    },
    draw,
  };

  const part = (from, lasts) => clamp((time - closing - from) / lasts);

  function step(dt) {
    time += dt;
    if (opening !== null) {
      const since = (from, lasts) => 1 - smooth(clamp((time - opening - from) / lasts));
      Object.assign(state, { ring: since(0, 0.4), sign: since(0, 0.4), bolts: since(0.1, 0.45), dial: since(0, 0.6), shut: since(0.5, 1.2) });
      if (state.shut === 0) [opening, closing] = [null, time];
    } else if (closing !== null) {
      // A heavy door: slow to start, and it lands.
      state.shut = smooth(part(0.1, 1.5)) * 0.4 + part(0.1, 1.5) ** 2.4 * 0.6;
      if (state.shut === 1 && now.landed !== closing) (now.landed = closing), (now.knock = 1);
      state.dial = smooth(part(1.55, 1.15));
      state.bolts = ease(part(2.05, 0.6));
      state.ring = smooth(part(2.5, 0.75));
      state.sign = smooth(part(2.35, 0.6));
      if (state.bolts === 1 && lands) {
        lands();
        lands = null;
        Object.assign(now, { knock: 0.7, wave: 1, waveAt: Math.PI / 2 });
      }
    }
    for (const w of waits) if (w.until <= time) w.done();
    waits = waits.filter((w) => w.until > time);
    const near = 1 - Math.exp(-dt * 3);
    for (const key of ['yaw', 'rise']) now[key] += (wanted[key] - now[key]) * near;
    now.knock *= Math.exp(-dt * 7);
    now.wave = Math.max(0, now.wave - dt * 0.95);
    for (let i = 0; i < 6; i++) {
      kept[i] = Math.max(0, kept[i] - dt);
      const goal = kept[i] > 0 ? 1 : 0.22 * state.ring;
      held[i] += (goal - held[i]) * (1 - Math.exp(-dt * (goal > held[i] ? 16 : 2.2)));
    }
  }

  function draw() {
    const density = Math.min(maxDensity, window.devicePixelRatio || 1) * loop.fineness;
    const [wide, high] = [canvas.clientWidth, canvas.clientHeight];
    const [width, height] = [Math.round(wide * density), Math.round(high * density)];
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });

    // The eye goes round the door, a little on the right so that the thickness of the metal shows.
    const { x, y, radius } = vault.frame;
    const yaw = 0.2 + now.yaw + Math.sin(time * 0.35) * 0.035;
    const pitch = 0.1 + now.rise + Math.sin(time * 0.27 + 1) * 0.02;
    const back = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const eye = back.map((v) => v * DISTANCE);
    const zoom = ((radius / EDGE) * DISTANCE) / (high / 2);
    const [low, far] = [2, 16];
    const jolt = Math.sin(time * 47) * now.knock * 0.005;
    const [sx, sy] = [(x / wide) * 2 - 1 + jolt, 1 - (y / high) * 2 + jolt * 0.6];
    const lens = new Float32Array([(zoom * high) / wide, 0, 0, 0, 0, zoom, 0, 0, -sx, -sy, (far + low) / (low - far), -1, 0, 0, (2 * far * low) / (low - far), 0]);
    const camera = multiply(lens, looking(eye, back));

    // Where each part is.
    const swing = -OPEN * (1 - state.shut);
    const [c, s] = [Math.cos(swing), Math.sin(swing)];
    // Around the axis of the hinge.
    const doorAt = new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, HINGE[0] - c * HINGE[0] - s * HINGE[1], 0, HINGE[1] + s * HINGE[0] - c * HINGE[1], 1]);
    const cam = CAM * (1 - state.bolts);
    const reach = foot(cam);
    const drawn = [
      ['frame', turnZ(0), -1],
      ['door', doorAt, -1],
      ['cam', multiply(doorAt, turnZ(cam)), -1],
      ['dial', multiply(doorAt, turnZ(-state.dial * Math.PI * 2.6 + Math.sin(clamp(state.dial * 1.6 - 0.6) * Math.PI) * 0.9)), -1],
    ];
    for (let i = 0; i < 6; i++) {
      const a = i * 60 * TURN;
      drawn.push(['bolt', multiply(doorAt, turnZ(a, Math.cos(a) * reach, Math.sin(a) * reach)), i]);
      // The rod goes from its pin on the cam to the foot of the bolt.
      const [px, py] = [RADIUS * Math.cos(a + cam), RADIUS * Math.sin(a + cam)];
      drawn.push(['rod', multiply(doorAt, turnZ(Math.atan2(Math.sin(a) * reach - py, Math.cos(a) * reach - px), px, py)), -1]);
    }

    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.viewport(0, 0, SHADOWS, SHADOWS);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shade.p);
    gl.uniformMatrix4fv(shade.at('uSunCamera'), false, SUN_CAMERA);
    for (const [name, model] of drawn) {
      gl.uniformMatrix4fv(shade.at('uModel'), false, model);
      gl.bindVertexArray(parts[name].array);
      gl.drawArrays(gl.TRIANGLES, 0, parts[name].count);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const inside = 1 - state.shut ** 6;
    const lights = (p) => {
      for (const [name, value] of [['uSign', state.sign], ['uRing', state.ring], ['uInside', inside], ['uWave', now.wave], ['uWaveAt', now.waveAt]]) gl.uniform1f(p.at(name), value);
      gl.uniformMatrix4fv(p.at('uCamera'), false, camera);
    };
    gl.useProgram(metal.p);
    lights(metal);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadows);
    gl.uniform1i(metal.at('uShadows'), 0);
    gl.uniformMatrix4fv(metal.at('uSunCamera'), false, SUN_CAMERA);
    gl.uniform3fv(metal.at('uEye'), eye);
    gl.uniform3fv(metal.at('uSunDir'), SUN);
    gl.uniform1f(metal.at('uSweep'), ((time * 0.34) % 3.2) - 1.3);
    gl.uniform1fv(metal.at('uHeld[0]'), held);
    for (const [name, model, bolt] of drawn) {
      gl.uniformMatrix4fv(metal.at('uModel'), false, model);
      gl.uniform1f(metal.at('uBolt'), bolt);
      gl.bindVertexArray(parts[name].array);
      gl.drawArrays(gl.TRIANGLES, 0, parts[name].count);
    }

    // The light in the air is added: it hides nothing.
    gl.disable(gl.DEPTH_TEST);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(air.p);
    lights(air);
    gl.bindVertexArray(square.array);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindVertexArray(null);
  }

  return vault;
}
