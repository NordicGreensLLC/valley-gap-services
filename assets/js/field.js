/* Valley Gap Services – living grass field + mower that cuts striped lawn.
   - Background: fixed full-viewport WebGL canvas. Tall-grass texture (wind-swayed, 2 parallax layers)
     blended with a striped mowed-lawn texture through a persistent "cut mask".
   - Desktop (hover + fine pointer): a mower trails behind the cursor and stamps the cut mask.
   - Touch / mobile: a light version – a mower drives across the screen as you scroll, cutting a strip.
   - prefers-reduced-motion: static tall grass, no mower.
   Everything is pointer-events:none and never blocks clicks or scrolling. */
(function () {
  'use strict';
  var bg = document.querySelector('.bg');
  var canvas = document.getElementById('field');
  var mower = document.getElementById('mower');
  var clipCanvas = document.getElementById('clippings');
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isTouch = window.matchMedia('(hover: none), (pointer: coarse)').matches || window.innerWidth < 900;

  /* ---------------- Cut mask (offscreen 2D canvas, persistent) ---------------- */
  var MASK_SCALE = 0.5; // mask resolution relative to CSS pixels
  var mask = document.createElement('canvas');
  var mctx = mask.getContext('2d');
  var maskDirty = true;

  function resizeMask() {
    var w = Math.max(2, Math.round(window.innerWidth * MASK_SCALE));
    var h = Math.max(2, Math.round(window.innerHeight * MASK_SCALE));
    if (mask.width === w && mask.height === h) return;
    var old = null;
    if (mask.width > 2 && mask.height > 2) { old = document.createElement('canvas'); old.width = mask.width; old.height = mask.height; old.getContext('2d').drawImage(mask, 0, 0); }
    mask.width = w; mask.height = h;
    if (old) mctx.drawImage(old, 0, 0, old.width, old.height, 0, 0, w, h);
    maskDirty = true;
  }
  resizeMask();

  // Stamp a soft-edged cut between two points (document/viewport CSS px)
  function stampCut(x0, y0, x1, y1, radius) {
    var s = MASK_SCALE;
    var r = radius * s;
    mctx.save();
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    // layered strokes: wide soft edge + solid core, gives a natural cut edge
    var passes = [[2.3, 0.10], [1.9, 0.16], [1.5, 0.28], [1.15, 0.55], [1.0, 1.0]];
    for (var i = 0; i < passes.length; i++) {
      mctx.globalAlpha = passes[i][1];
      mctx.strokeStyle = '#fff';
      mctx.lineWidth = r * 2 * passes[i][0];
      mctx.beginPath();
      mctx.moveTo(x0 * s, y0 * s);
      mctx.lineTo(x1 * s, y1 * s);
      mctx.stroke();
    }
    mctx.restore();
    maskDirty = true;
  }

  /* ---------------- WebGL background ---------------- */
  var gl = null;
  try {
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' }) ||
         canvas.getContext('experimental-webgl');
  } catch (e) { gl = null; }

  var DPR = Math.min(window.devicePixelRatio || 1, isTouch ? 1.25 : 1.5);
  var start = performance.now();
  var glReady = false;
  var prog, uTime, uRes, uTallSize, uMowSize, uWind, uTall, uMow, uMask;

  var VS = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0);}';
  var FS = [
    'precision mediump float;',
    'varying vec2 vUv;',
    'uniform sampler2D uTall; uniform sampler2D uMow; uniform sampler2D uMask;',
    'uniform float uTime; uniform vec2 uRes; uniform vec2 uTallSize; uniform vec2 uMowSize; uniform float uWind;',
    // cover-fit uv
    'vec2 cover(vec2 uv, vec2 tex){',
    '  float rs = uRes.x/uRes.y; float rt = tex.x/tex.y;',
    '  vec2 o = uv;',
    '  if (rs > rt) { o.y = (uv.y-0.5)*(rt/rs)+0.5; } else { o.x = (uv.x-0.5)*(rs/rt)+0.5; }',
    '  return clamp(o, 0.001, 0.999);',
    '}',
    'void main(){',
    '  vec2 uv = vUv;',
    '  float t = uTime;',
    // large rolling gust that travels across the field
    '  float gust = sin(uv.x*3.1 + uv.y*1.7 - t*0.55) * 0.5 + 0.5;',
    '  gust = pow(gust, 2.0);',
    // layer 1: base tall grass, gentle sway
    '  vec2 w1 = vec2(sin(uv.y*9.0 + t*1.3) + 0.6*sin(uv.x*5.0 - t*0.9 + uv.y*3.0), 0.45*sin(uv.x*7.0 + t*1.1));',
    '  w1 *= (0.0035 + 0.006*gust) * uWind;',
    '  vec3 tallA = texture2D(uTall, cover(uv, uTallSize) + w1).rgb;',
    // layer 2: slightly zoomed + offset copy with a different sway phase => parallax depth of blades
    '  vec2 uv2 = (uv-0.5)*0.93 + 0.5 + vec2(0.013, -0.009);',
    '  vec2 w2 = vec2(sin(uv.y*13.0 - t*1.7 + 1.3) + 0.5*sin(uv.x*8.0 + t*1.2), 0.5*cos(uv.x*9.0 - t*0.8));',
    '  w2 *= (0.006 + 0.010*gust) * uWind;',
    '  vec3 tallB = texture2D(uTall, cover(uv2, uTallSize) + w2).rgb;',
    '  float lumB = dot(tallB, vec3(0.299,0.587,0.114));',
    '  float bladeMask = smoothstep(0.30, 0.62, lumB);', // only the brighter blade tips overlay
    '  vec3 tall = mix(tallA, tallB*1.04, bladeMask*0.55);',
    // light ripple from the gust
    '  tall *= 0.94 + 0.10*gust;',
    // mowed striped lawn (stripes vertical in texture -> keep)
    '  vec3 mow = texture2D(uMow, cover(uv, uMowSize)).rgb;',
    '  float cut = texture2D(uMask, uv).r;',
    '  cut = smoothstep(0.05, 0.85, cut);',
    // darker rim where cut meets tall grass (shadow of standing grass edge)
    '  float rim = smoothstep(0.0, 0.35, cut) * (1.0 - smoothstep(0.35, 0.9, cut));',
    '  vec3 col = mix(tall, mow, cut);',
    '  col *= 1.0 - rim*0.22;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('shader', gl.getShaderInfoLog(s)); return null; }
    return s;
  }
  var textures = {};
  function makeTexture(unit) {
    var tx = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([60, 110, 40, 255]));
    return tx;
  }
  function loadImage(src, cb) {
    var img = new Image();
    img.onload = function () { cb(img); };
    img.onerror = function () { console.warn('image failed', src); };
    img.src = src;
  }

  if (gl) {
    var vs = compile(gl.VERTEX_SHADER, VS), fs = compile(gl.FRAGMENT_SHADER, FS);
    if (vs && fs) {
      prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.useProgram(prog);
        var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        var aPos = gl.getAttribLocation(prog, 'aPos'); gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        uTime = gl.getUniformLocation(prog, 'uTime');
        uRes = gl.getUniformLocation(prog, 'uRes');
        uTallSize = gl.getUniformLocation(prog, 'uTallSize');
        uMowSize = gl.getUniformLocation(prog, 'uMowSize');
        uWind = gl.getUniformLocation(prog, 'uWind');
        textures.tall = makeTexture(0); textures.mow = makeTexture(1); textures.mask = makeTexture(2);
        gl.uniform1i(gl.getUniformLocation(prog, 'uTall'), 0);
        gl.uniform1i(gl.getUniformLocation(prog, 'uMow'), 1);
        gl.uniform1i(gl.getUniformLocation(prog, 'uMask'), 2);
        gl.uniform2f(uTallSize, 16, 9); gl.uniform2f(uMowSize, 16, 9);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        loadImage('assets/fx/tall-grass.webp', function (img) {
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, textures.tall);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          gl.uniform2f(uTallSize, img.width, img.height);
          bg.classList.add('webgl');
        });
        loadImage('assets/fx/mowed.webp', function (img) {
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, textures.mow);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          gl.uniform2f(uMowSize, img.width, img.height);
        });
        glReady = true;
      }
    }
  }

  function resizeGL() {
    var w = Math.round(window.innerWidth * DPR), h = Math.round(window.innerHeight * DPR);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (glReady) { gl.viewport(0, 0, w, h); gl.uniform2f(uRes, w, h); }
    if (clipCanvas) { clipCanvas.width = w; clipCanvas.height = h; }
  }
  resizeGL();
  window.addEventListener('resize', function () { resizeGL(); resizeMask(); });

  /* ---------------- Mower motion ---------------- */
  var mowerW = 84, deckLen = 0; // cutting width in CSS px (computed from sprite size)
  function mowerSize() {
    var w = window.innerWidth;
    mowerW = w < 600 ? 58 : (w < 1100 ? 74 : 92);
    mower.style.width = mowerW + 'px';
    mower.style.height = (mowerW * 1.55) + 'px';
    mower.style.marginLeft = (-mowerW / 2) + 'px';
    mower.style.marginTop = (-mowerW * 1.55 / 2) + 'px';
    deckLen = mowerW * 1.5; // cutting width -> cut swath
  }
  mowerSize();
  window.addEventListener('resize', mowerSize);

  var pointer = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5, seen: false };
  var m = { x: pointer.x, y: pointer.y + 140, vx: 0, vy: 0, angle: 0, lastCutX: null, lastCutY: null };
  var trail = isTouch ? 0 : 95; // how far behind the cursor the mower trails

  if (!isTouch) {
    window.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      pointer.x = e.clientX; pointer.y = e.clientY;
      if (!pointer.seen) { pointer.seen = true; m.x = pointer.x; m.y = pointer.y + trail; mower.classList.add('on'); }
    }, { passive: true });
    document.addEventListener('mouseleave', function () { mower.classList.remove('on'); pointer.seen = false; });
  }

  /* ---------------- Grass clippings particles ---------------- */
  var cctx = clipCanvas ? clipCanvas.getContext('2d') : null;
  var parts = [];
  function spawnClippings(x, y, angle, speed) {
    if (!cctx || reduceMotion) return;
    var n = Math.min(5, 1 + Math.floor(speed / 6));
    for (var i = 0; i < n; i++) {
      var side = Math.random() < 0.5 ? -1 : 1;
      var a = angle + Math.PI + side * (0.6 + Math.random() * 0.9); // spray backwards/sideways from deck
      var sp = 1.5 + Math.random() * 3.5;
      parts.push({
        x: x + (Math.random() - 0.5) * deckLen, y: y + (Math.random() - 0.5) * deckLen * 0.4,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
        life: 1, size: 3 + Math.random() * 5,
        hue: 80 + Math.random() * 30, light: 35 + Math.random() * 25
      });
    }
    if (parts.length > 220) parts.splice(0, parts.length - 220);
  }
  function drawClippings(dt) {
    if (!cctx) return;
    cctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.94; p.vy = p.vy * 0.94 + 0.08 * dt; p.rot += p.vr * dt;
      p.life -= 0.018 * dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      cctx.save();
      cctx.translate(p.x, p.y); cctx.rotate(p.rot);
      cctx.globalAlpha = Math.min(1, p.life) * 0.9;
      cctx.fillStyle = 'hsl(' + p.hue + ',55%,' + p.light + '%)';
      cctx.fillRect(-p.size / 2, -0.9, p.size, 1.8);
      cctx.restore();
    }
  }

  /* ---------------- Touch: auto-mow strip on scroll ---------------- */
  var auto = { x: -200, y: 0, dir: 1, lastScroll: window.scrollY, lastCutX: null };
  function autoMowOnScroll() {
    if (!isTouch || reduceMotion) return;
    var sy = window.scrollY;
    var d = sy - auto.lastScroll; auto.lastScroll = sy;
    if (Math.abs(d) < 0.5) return;
    var W = window.innerWidth;
    var y = window.innerHeight * 0.62;
    if (auto.lastCutX === null) { auto.x = d > 0 ? -mowerW : W + mowerW; auto.lastCutX = auto.x; }
    auto.dir = d > 0 ? 1 : -1;
    var nx = auto.x + d * 0.9; // mower travels with scroll
    if (nx > W + mowerW * 1.5) nx = -mowerW * 1.5;
    if (nx < -mowerW * 1.5) nx = W + mowerW * 1.5;
    // cut between old and new x only if continuous (not wrapped)
    if (Math.abs(nx - auto.x) < W * 0.5) stampCut(auto.x, y, nx, y, mowerW * 0.55);
    auto.x = nx;
    mower.classList.add('on');
    mower.style.transform = 'translate3d(' + auto.x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) rotate(' + (auto.dir > 0 ? 90 : -90) + 'deg)';
    clearTimeout(auto.hideT);
    auto.hideT = setTimeout(function () { mower.classList.remove('on'); }, 1400);
  }
  if (isTouch) window.addEventListener('scroll', autoMowOnScroll, { passive: true });

  /* ---------------- Main loop ---------------- */
  var last = performance.now();
  var running = true;
  document.addEventListener('visibilitychange', function () { running = !document.hidden; if (running) { last = performance.now(); requestAnimationFrame(frame); } });

  function frame(now) {
    if (!running) return;
    var dt = Math.min(3, (now - last) / 16.667); last = now;
    var t = (now - start) / 1000;

    if (!isTouch && !reduceMotion && pointer.seen) {
      // target point: a bit behind the cursor along the mower's current heading
      var dx = pointer.x - m.x, dy = pointer.y - m.y;
      var dist = Math.hypot(dx, dy);
      var tx = pointer.x, ty = pointer.y;
      if (dist > 1) { tx = pointer.x - (dx / dist) * Math.min(trail, dist); ty = pointer.y - (dy / dist) * Math.min(trail, dist); }
      // critically-damped-ish spring follow
      var k = 0.085, damp = 0.78;
      m.vx = (m.vx + (tx - m.x) * k * dt) * Math.pow(damp, dt);
      m.vy = (m.vy + (ty - m.y) * k * dt) * Math.pow(damp, dt);
      m.x += m.vx * dt; m.y += m.vy * dt;
      var speed = Math.hypot(m.vx, m.vy);
      if (speed > 0.35) {
        var target = Math.atan2(m.vy, m.vx) + Math.PI / 2; // sprite faces up
        var diff = target - m.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        m.angle += diff * Math.min(1, 0.14 * dt);
      }
      // subtle engine vibration
      var vib = speed > 0.5 ? Math.sin(t * 60) * 0.6 : 0;
      mower.style.transform = 'translate3d(' + (m.x + vib).toFixed(2) + 'px,' + (m.y - vib).toFixed(2) + 'px,0) rotate(' + m.angle.toFixed(4) + 'rad)';

      // cut under the deck (front part of the mower)
      if (m.lastCutX !== null && speed > 0.25) {
        // deck is toward the front of the sprite (sprite faces up at angle 0)
        var fx = m.x + Math.sin(m.angle) * mowerW * 0.35;
        var fy = m.y - Math.cos(m.angle) * mowerW * 0.35;
        stampCut(m.lastCutX, m.lastCutY, fx, fy, deckLen * 0.5);
        if (speed > 2) spawnClippings(m.x - Math.sin(m.angle) * mowerW * 0.2, m.y + Math.cos(m.angle) * mowerW * 0.2, m.angle - Math.PI / 2, speed);
        m.lastCutX = fx; m.lastCutY = fy;
      } else {
        m.lastCutX = m.x + Math.sin(m.angle) * mowerW * 0.35; m.lastCutY = m.y - Math.cos(m.angle) * mowerW * 0.35;
      }
    }

    if (glReady) {
      if (maskDirty) {
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, textures.mask);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
        maskDirty = false;
      }
      gl.uniform1f(uTime, reduceMotion ? 0 : t);
      gl.uniform1f(uWind, reduceMotion ? 0 : 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    drawClippings(dt);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  if (reduceMotion && mower) mower.style.display = 'none';
})();
