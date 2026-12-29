// The sign of Ava, at the top of the website: the three strokes of her logo, standing in the night as a lit sign, with
// their light on the ground. It shows what she is doing, like her voice screen in the interface: a blue light runs along
// the strokes while she works, the violet ones breathe while she waits for your answer.
//
// WebGL 2, without a library. Each stroke is a sheared box, so a ray meets it with three subtractions: the whole scene is
// one fragment shader on two triangles. createSign() returns null when WebGL 2 is missing.

import { frames } from './frames.js';

const VERTEX = `#version 300 es
in vec2 at; out vec2 vAt;
void main() { vAt = at; gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt; out vec4 color;
uniform vec2 uSize;
uniform vec3 uEye, uRight, uUp, uBack;
uniform vec2 uShift; uniform float uView;
uniform float uTime, uDrawn, uFlow, uWork, uAsk, uFlash;
uniform vec3 uFlashColor, uNight;
uniform float uFocus; // how much of the left stays dark, for the words

const vec3 VIOLET = vec3(0.718, 0.643, 1.0), BLUE = vec3(0.44, 0.78, 1.0);
const vec3 DEEP_VIOLET = vec3(0.33, 0.22, 0.80), DEEP_BLUE = vec3(0.09, 0.34, 0.80);
const float HIGH = 2.2, WIDE = 0.5, DEEP = 0.26;
// The logo: where each stroke starts on the ground, and how much it leans.
const vec3 START = vec3(-1.6, 0.3, 0.3), LEAN = vec3(0.45455, -0.40909, 0.36364);
const vec3 BEHIND = vec3(0.0, -0.05, 0.0);

float random(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

/** How much light a place of the sign gives: s goes from 0 to 3 along the strokes. */
float lit(int i, float s) {
  float drawn = smoothstep(0.0, 0.16, uDrawn - s);
  float breath = i < 2 ? mix(1.0, 0.80 + 0.32 * sin(uTime * 2.6), uAsk) : mix(1.0, 0.42, uAsk);
  return drawn * breath;
}
vec3 running(float s) {
  float a = exp(-pow((s - uFlow) * 3.4, 2.0)) * uWork;
  float f = exp(-pow((s - uFlash * 4.2 + 0.4) * 2.2, 2.0)) * step(0.001, uFlash);
  return vec3(0.75, 0.92, 1.0) * a * 0.75 + uFlashColor * f * 0.9;
}

/** The nearest stroke on the way of a ray: its color, and how far (a large number: none). */
vec4 strokes(vec3 from, vec3 ray) {
  vec4 best = vec4(0.0, 0.0, 0.0, 1e5);
  for (int i = 0; i < 3; i++) {
    float lean = LEAN[i];
    vec3 o = vec3(from.x - lean * from.y - START[i], from.y, from.z - BEHIND[i]);
    vec3 d = vec3(ray.x - lean * ray.y, ray.y, ray.z);
    d = mix(d, vec3(1e-5), vec3(lessThan(abs(d), vec3(1e-5))));
    vec3 a = (vec3(0.0, 0.0, -DEEP) - o) / d, b = (vec3(WIDE, HIGH, DEEP) - o) / d;
    vec3 near = min(a, b), far = max(a, b);
    float t = max(max(near.x, near.y), near.z), end = min(min(far.x, far.y), far.z);
    if (t > end || end < 0.0 || t < 0.0 || t > best.w) continue;
    vec3 p = o + d * t;
    float h = p.y / HIGH, along = i == 1 ? 2.0 - h : float(i) + h;
    if (i == 1) along = 1.0 + (1.0 - h);
    vec3 bright = i == 2 ? BLUE : VIOLET, deep = i == 2 ? DEEP_BLUE : DEEP_VIOLET;
    float on = lit(i, along);
    vec3 c;
    if (t == near.z) {
      // The front: from deep at the foot to bright at the top, with a fine clear border.
      c = mix(mix(deep, bright, 0.35), bright, smoothstep(-0.1, 0.95, h));
      if (i == 1) c *= 1.0 - 0.42 * smoothstep(0.62, 1.0, h) - 0.30 * smoothstep(0.30, 0.0, h);
      float side = min(p.x, WIDE - p.x), border = 1.0 - smoothstep(0.0, 0.028, min(side, HIGH - p.y));
      c += border * 0.16;
      c += running(along) * (i == 1 ? 0.8 : 1.0);
      c = mix(vec3(0.050, 0.058, 0.130) + border * 0.10, c, on);
    } else if (t == near.y) {
      c = mix(vec3(0.07, 0.08, 0.17), mix(bright, vec3(1.0), 0.35), on);
    } else {
      float lateral = smoothstep(-DEEP, DEEP, p.z);
      c = mix(deep * 0.30, deep * 0.85, lateral * (0.45 + 0.55 * h)) + running(along) * 0.35;
      c = mix(vec3(0.030, 0.036, 0.085), c, on);
    }
    best = vec4(c, t);
  }
  return best;
}

/** The light in the air around the strokes, along a ray. */
vec3 halo(vec3 from, vec3 ray, float until) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    // The nearest approach between the ray and the middle line of the stroke.
    vec3 a = vec3(START[i] + WIDE * 0.5, 0.0, 0.0), u = vec3(LEAN[i], 1.0, 0.0) * HIGH, w = from - a;
    float uu = dot(u, u), ur = dot(u, ray), uw = dot(u, w), rw = dot(ray, w), den = uu - ur * ur;
    float s = clamp((uw - ur * rw) / max(den, 1e-4), 0.0, 1.0);
    float t = clamp(dot(a + u * s - from, ray), 0.0, until);
    float d = length(from + ray * t - a - u * s);
    vec3 c = i == 2 ? mix(DEEP_BLUE, BLUE, 0.45) : mix(DEEP_VIOLET, VIOLET, 0.40);
    float along = i == 1 ? 2.0 - s : float(i) + s;
    sum += (c * (1.0 + 0.5 * uFlash * (1.0 - uFlash) * 4.0) + running(along) * 0.5) * lit(i, along) * (0.050 / (0.10 + d * d) + 0.10 * exp(-d * 1.1));
  }
  return sum;
}

/** The light that falls on the ground. */
vec3 onGround(vec3 p) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 3; i++) for (int k = 0; k < 5; k++) {
    float s = (float(k) + 0.5) / 5.0;
    vec3 to = vec3(START[i] + WIDE * 0.5 + LEAN[i] * HIGH * s, HIGH * s, 0.0) - p;
    float d2 = dot(to, to), along = i == 1 ? 2.0 - s : float(i) + s;
    sum += ((i == 2 ? BLUE * 0.8 : mix(DEEP_VIOLET, VIOLET, 0.6)) + running(along)) * lit(i, along) * (to.y + 0.12) / (d2 * sqrt(d2) + 0.12);
  }
  return sum * 0.040;
}

void main() {
  float aspect = uSize.x / uSize.y;
  vec3 c = vec3(0.0);
  vec2 pixel = 2.0 / uSize;
  float grain = random(gl_FragCoord.xy);

  vec2 at = (vAt - uShift) * uView * vec2(aspect, 1.0);
  vec3 ray = normalize(uRight * at.x + uUp * at.y - uBack);

  // Behind: the night, a little lighter near the horizon, where the light of the sign stays in the air.
  float level = ray.y;
  vec3 behind = uNight + vec3(0.045, 0.040, 0.115) * exp(-abs(level) * 9.0);
  float ground = ray.y < -0.001 ? -uEye.y / ray.y : 1e5;
  if (ground < 60.0) {
    vec3 p = uEye + ray * ground;
    float away = length(p.xz);
    vec3 floorColor = uNight * 0.72 + onGround(p) * (0.75 + 0.25 * grain);
    // A polished ground: the picture of the sign, longer and softer as it goes away from it.
    vec3 mirror = vec3(0.0);
    vec3 up = vec3(ray.x, -ray.y, ray.z);
    for (int i = 0; i < 7; i++) {
      float r = (float(i) + random(gl_FragCoord.xy + float(i) * 7.3)) / 7.0 - 0.5;
      float wide = random(gl_FragCoord.yx + float(i) * 3.1) - 0.5;
      vec3 d = normalize(up + vec3(wide * 0.020, r * 0.13, 0.0));
      vec4 hit = strokes(p, d);
      if (hit.w < 1e4) { float high = p.y + d.y * hit.w; mirror += hit.rgb * exp(-high * 0.85); }
    }
    mirror /= 7.0;
    float fresnel = 0.16 + 0.60 * pow(1.0 - abs(ray.y), 6.0);
    floorColor += mirror * fresnel;
    c = mix(floorColor, behind, smoothstep(5.0, 26.0, away));
  } else c = behind;

  // The sign itself, four rays per pixel for clean edges.
  vec4 sum = vec4(0.0);
  float near = min(ground, 60.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = (vec2(i & 1, i >> 1) - 0.5) * 0.5 + vec2(0.125, -0.125) * (i == 0 || i == 3 ? 1.0 : -1.0);
    vec2 q = (vAt + o * pixel - uShift) * uView * vec2(aspect, 1.0);
    vec4 hit = strokes(uEye, normalize(uRight * q.x + uUp * q.y - uBack));
    if (hit.w < 1e4) sum += vec4(hit.rgb, 1.0);
  }
  sum *= 0.25;
  c = c * (1.0 - sum.a) + sum.rgb;
  c += halo(uEye, ray, near) * (0.55 - 0.40 * sum.a);

  // Dark where the words are, and at the foot of the picture, where the page goes on.
  float words = smoothstep(-0.15, 0.75, vAt.x + uFocus);
  float foot = smoothstep(-1.0, -0.62, vAt.y) * smoothstep(1.02, 0.72, vAt.y);
  c = mix(uNight, c, mix(0.22, 1.0, words) * foot);
  c += (grain - 0.5) / 160.0;
  color = vec4(c, 1.0);
}`;

const NIGHT = [0.0392, 0.051, 0.1255];

export function createSign(canvas, { maxDensity = 1.5 } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  let program;
  const places = new Map();
  const at = (name) => places.get(name) ?? (places.set(name, gl.getUniformLocation(program, name)), places.get(name));
  const prepare = () => {
    places.clear();
    program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(program, s);
    }
    gl.bindAttribLocation(program, 0, 'at');
    gl.linkProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  };
  prepare();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => (prepare(), draw()));

  const loop = frames((dt) => (step(dt), draw()));
  const now = { time: 0, drawn: 0, flow: 0, work: 0, ask: 0, flash: 0, yaw: -0.42, rise: 0 };
  const wanted = { work: 0, ask: 0, yaw: -0.42, rise: 0 };
  let flashColor = [1, 1, 1];

  const sign = {
    /** Where the sign stands in the picture (from -1 to 1), and how large. */
    frame: { shift: [0.45, -0.1], distance: 7.4, focus: 0.1 },
    /** 'idle', 'work' or 'ask'. */
    show(state) {
      wanted.work = state === 'work' ? 1 : 0;
      wanted.ask = state === 'ask' ? 1 : 0;
    },
    /** A light goes through the three strokes once: your answer. */
    flash(color) {
      flashColor = color;
      now.flash = 0.001;
    },
    /** The pointer, from -1 to 1: the sign turns a little towards it. */
    look(x, y) {
      wanted.yaw = -0.42 + x * 0.3;
      wanted.rise = y * 0.25;
    },
    start: loop.start,
    stop: loop.stop,
    /** Everything lit at once, without movement. */
    settle() {
      Object.assign(now, { drawn: 4, flash: 0 }, wanted, { work: 0 });
      draw();
    },
    draw,
  };

  function step(dt) {
    now.time += dt;
    now.drawn = Math.min(4, now.drawn + dt * 1.9);
    // The blue light: a pass along the strokes, a pause, then again.
    now.flow = ((now.time * 1.5) % 4.6) - 0.6;
    if (now.flash) now.flash = now.flash + dt * 0.95 >= 1 ? 0 : now.flash + dt * 0.95;
    const near = 1 - Math.exp(-dt * 3.2);
    for (const key of ['work', 'ask', 'yaw', 'rise']) now[key] += (wanted[key] - now[key]) * near;
  }

  function draw() {
    const density = Math.min(maxDensity, window.devicePixelRatio || 1) * loop.fineness;
    const [width, height] = [Math.round(canvas.clientWidth * density), Math.round(canvas.clientHeight * density)];
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const { shift, distance, focus } = sign.frame;
    const [pitch, yaw] = [0.085 + now.rise * 0.12, now.yaw];
    const back = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const eye = [back[0] * distance, 0.95 + back[1] * distance, back[2] * distance];
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)];
    gl.viewport(0, 0, width, height);
    gl.useProgram(program);
    gl.uniform2f(at('uSize'), width, height);
    for (const [name, value] of [['uEye', eye], ['uRight', right], ['uUp', up], ['uBack', back], ['uNight', NIGHT], ['uFlashColor', flashColor]]) gl.uniform3fv(at(name), value);
    gl.uniform2fv(at('uShift'), shift);
    for (const [name, value] of [['uView', 0.3], ['uTime', now.time], ['uDrawn', now.drawn], ['uFlow', now.flow], ['uWork', now.work], ['uAsk', now.ask], ['uFlash', now.flash], ['uFocus', focus]]) gl.uniform1f(at(name), value);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return sign;
}
