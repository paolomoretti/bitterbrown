(function () {
  "use strict";

  const canvas = document.getElementById("glitch-stage");
  if (!canvas) return;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;

  const prefersReducedMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Tunable glitch & rare artifact parameters (no horizontal or vertical line glitches)
  const CONFIG = {
    baseIntensity: 0.3,
    spikeMin: 1.85,
    spikeMax: 2.05,
    logDecayK: 18,
    artifacts: {
      enabled: true,
      maxConcurrent: 1, // at most one artifact at a time
      minGapMs: 2000, // pause before next artifact appears
      maxGapMs: 5800,
      minLifeMs: 1000, // calm, slow presence
      maxLifeMs: 2400
    }
  };

  const SCALE = 2;
  let w = 0;
  let h = 0;

  // Offscreen static grain tile
  const NOISE_SIZE = 192;
  const noiseCanvas = document.createElement("canvas");
  noiseCanvas.width = NOISE_SIZE;
  noiseCanvas.height = NOISE_SIZE;
  const noiseCtx = noiseCanvas.getContext("2d");

  // Offscreen coarse shade field covering 100% of the viewport edge-to-edge
  const FIELD_W = 56;
  const FIELD_H = 36;
  const fieldCanvas = document.createElement("canvas");
  fieldCanvas.width = FIELD_W;
  fieldCanvas.height = FIELD_H;
  const fieldCtx = fieldCanvas.getContext("2d");

  const BAYER4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5]
  ];

  const pops = [];

  // Irregular dynamic intensity envelope:
  // Rests around 0.3, surges irregularly to ~2.0, returns logarithmically to 0.3
  const BASE_INTENSITY = CONFIG.baseIntensity;
  const LOG_K = CONFIG.logDecayK;
  const LOG_DENOM = Math.log(1 + LOG_K);

  const env = {
    value: BASE_INTENSITY,
    phase: "idle",
    phaseStart: 0,
    startVal: BASE_INTENSITY,
    peakVal: 2.0,
    attackMs: 75,
    decayMs: 2200,
    nextSpikeAt: 0,
    aftershockDone: false
  };

  let nextPopAt = 0;
  let frame = 0;

  function scheduleNextSpike(now, quick) {
    const gap = quick
      ? 260 + Math.random() * 620
      : 1400 + Math.pow(Math.random(), 1.35) * 5400;
    env.nextSpikeAt = now + gap;
  }

  function triggerSpike(now, minPeak, maxPeak) {
    env.phase = "attack";
    env.phaseStart = now;
    env.startVal = env.value;
    env.peakVal = minPeak + Math.random() * (maxPeak - minPeak);
    env.attackMs = 40 + Math.random() * 75;
    env.decayMs = 1500 + Math.random() * 2100;
    env.aftershockDone = false;
  }

  function updateEnvelope(now) {
    if (env.nextSpikeAt === 0) {
      env.nextSpikeAt = now + 700 + Math.random() * 1400;
    }

    if (env.phase === "idle") {
      const wander = Math.sin(now * 0.0017) * 0.025 + Math.cos(now * 0.0041) * 0.015;
      env.value = Math.max(0.26, BASE_INTENSITY + wander);
      if (now >= env.nextSpikeAt) {
        triggerSpike(now, CONFIG.spikeMin, CONFIG.spikeMax);
      }
    } else if (env.phase === "attack") {
      const u = Math.min(1, (now - env.phaseStart) / env.attackMs);
      env.value = env.startVal + (env.peakVal - env.startVal) * (1 - Math.pow(1 - u, 3));
      if (u >= 1) {
        env.phase = "decay";
        env.phaseStart = now;
        env.startVal = env.peakVal;
      }
    } else if (env.phase === "decay") {
      const u = Math.min(1, (now - env.phaseStart) / env.decayMs);
      const logReturn = 1 - Math.log(1 + LOG_K * u) / LOG_DENOM;
      env.value = BASE_INTENSITY + (env.startVal - BASE_INTENSITY) * logReturn;

      if (!env.aftershockDone && u > 0.28 && u < 0.65 && Math.random() < 0.012) {
        env.aftershockDone = true;
        triggerSpike(now, 1.25, 1.95);
        return env.value;
      }

      if (u >= 1) {
        env.phase = "idle";
        env.value = BASE_INTENSITY;
        scheduleNextSpike(now, Math.random() < 0.22);
      }
    }

    return env.value;
  }

  function buildNoiseTile() {
    const img = noiseCtx.createImageData(NOISE_SIZE, NOISE_SIZE);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = Math.random();
      let v;
      if (r < 0.09) v = 225 + ((Math.random() * 30) | 0);
      else if (r < 0.3) v = 72 + ((Math.random() * 68) | 0);
      else v = 14 + ((Math.random() * 36) | 0);
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
    noiseCtx.putImageData(img, 0, 0);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const vw = Math.max(
      1,
      Math.round(rect.width || window.innerWidth || document.documentElement.clientWidth)
    );
    const vh = Math.max(
      1,
      Math.round(rect.height || window.innerHeight || document.documentElement.clientHeight)
    );
    w = Math.max(160, Math.ceil(vw / SCALE));
    h = Math.max(120, Math.ceil(vh / SCALE));
    canvas.width = w;
    canvas.height = h;
    ctx.imageSmoothingEnabled = false;
  }

  function renderShadeField(t, intensity) {
    const img = fieldCtx.createImageData(FIELD_W, FIELD_H);
    const d = img.data;
    const surge = Math.max(0, intensity - BASE_INTENSITY);
    const contrastBoost = 0.85 + surge * 0.28;
    // Organic 2D turbulence tremor during surges (no straight lines)
    const jx = surge > 0.15 ? (Math.random() - 0.5) * surge * 0.16 : 0;
    const jy = surge > 0.15 ? (Math.random() - 0.5) * surge * 0.16 : 0;

    for (let y = 0; y < FIELD_H; y++) {
      const ny = y / FIELD_H + jy;
      for (let x = 0; x < FIELD_W; x++) {
        const nx = x / FIELD_W + jx;
        const w1 = Math.sin(nx * 5.2 + t * 0.35 + Math.cos(ny * 3.1 - t * 0.2));
        const w2 = Math.cos(ny * 7.4 - t * 0.28 + Math.sin(nx * 4.3 + t * 0.17));
        const w3 = Math.sin((nx - ny) * 9.5 + t * 0.65) * 0.45;
        let val = (w1 + w2 + w3) * 0.23 + 0.52;
        const bayer = BAYER4[y & 3][x & 3] / 16 - 0.5;
        val = Math.max(0, Math.min(1, val + bayer * (0.15 + surge * 0.05)));

        const shade =
          14 +
          Math.pow(val, 2.05) * 135 * contrastBoost +
          (val > 0.76 ? (val - 0.76) * (300 + surge * 90) : 0);
        const c = Math.max(10, Math.min(232, shade | 0));
        const idx = (y * FIELD_W + x) * 4;
        d[idx] = c;
        d[idx + 1] = c;
        d[idx + 2] = c;
        d[idx + 3] = 255;
      }
    }
    fieldCtx.putImageData(img, 0, 0);
  }

  function scheduleNextPop(now) {
    const a = CONFIG.artifacts;
    nextPopAt = now + a.minGapMs + Math.random() * (a.maxGapMs - a.minGapMs);
  }

  // Only chunky block / halftone / negative patches — never thin horizontal or vertical lines
  function spawnSlowPop(now) {
    const a = CONFIG.artifacts;
    const kindRoll = Math.random();
    let kind;
    if (kindRoll < 0.48) kind = "dither";
    else if (kindRoll < 0.8) kind = "slab";
    else kind = "invert";

    const pw = Math.max(24, (w * (0.11 + Math.random() * 0.17)) | 0);
    const ph = Math.max(20, (h * (0.1 + Math.random() * 0.16)) | 0);

    const palette = [12, 34, 68, 120, 176, 224];
    const shade = palette[(Math.random() * palette.length) | 0];
    const lifeMs = a.minLifeMs + Math.random() * (a.maxLifeMs - a.minLifeMs);

    pops.push({
      kind,
      x: (Math.random() * (w - pw * 0.5) - pw * 0.1) | 0,
      y: (Math.random() * (h - ph * 0.5) - ph * 0.1) | 0,
      w: pw,
      h: ph,
      shade,
      bornAt: now,
      expiresAt: now + lifeMs,
      step: 2 + ((Math.random() * 3) | 0)
    });
  }

  function drawDitherBlock(p, ox, oy) {
    const step = p.step;
    ctx.fillStyle = `rgb(${p.shade},${p.shade},${p.shade})`;
    const threshold = (p.shade / 255) * 16;
    const cols = Math.min(96, Math.ceil(p.w / step));
    const rows = Math.min(96, Math.ceil(p.h / step));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (BAYER4[r & 3][c & 3] < threshold) {
          ctx.fillRect(ox + c * step, oy + r * step, step, step);
        }
      }
    }
  }

  function renderFrame(now) {
    frame++;
    const intensity = updateEnvelope(now);
    const t = frame * (0.025 + intensity * 0.014);

    // 1. Full-bleed shaded monochrome backdrop
    if (frame % 2 === 0 || frame === 1 || intensity > 1.1) {
      renderShadeField(t, intensity);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fieldCanvas, 0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    // 2. Full-bleed animated photocopy static grain
    if (frame % 7 === 0 || intensity > 1.3) {
      buildNoiseTile();
    }
    const nox = -((Math.random() * NOISE_SIZE) | 0);
    const noy = -((Math.random() * NOISE_SIZE) | 0);
    ctx.save();
    ctx.globalAlpha = Math.min(0.58, 0.18 + intensity * 0.18);
    for (let y = noy; y < h; y += NOISE_SIZE) {
      for (let x = nox; x < w; x += NOISE_SIZE) {
        ctx.drawImage(noiseCanvas, x, y);
      }
    }
    ctx.restore();

    // 3. Rare, slow chunky block/dither artifacts (never horizontal or vertical lines)
    if (CONFIG.artifacts.enabled) {
      if (nextPopAt === 0) {
        scheduleNextPop(now);
      }
      if (pops.length < CONFIG.artifacts.maxConcurrent && now >= nextPopAt) {
        spawnSlowPop(now);
      }
    }

    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      const total = Math.max(1, p.expiresAt - p.bornAt);
      const age = now - p.bornAt;
      if (age >= total) {
        pops.splice(i, 1);
        scheduleNextPop(now);
        continue;
      }

      const progress = age / total;
      let alpha = 1;
      if (progress < 0.18) alpha = progress / 0.18;
      else if (progress > 0.68) alpha = (1 - progress) / 0.32;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.82));
      if (p.kind === "invert") {
        ctx.globalCompositeOperation = "difference";
        ctx.fillStyle = "#e8e8e8";
        ctx.fillRect(p.x, p.y, p.w, p.h);
      } else if (p.kind === "dither") {
        drawDitherBlock(p, p.x, p.y);
      } else {
        ctx.fillStyle = `rgb(${p.shade},${p.shade},${p.shade})`;
        ctx.fillRect(p.x, p.y, p.w, p.h);
      }
      ctx.restore();
    }

    // 4. Brief photocopy exposure pulse right at peak surges (~2.0)
    if (intensity > 1.78 && Math.random() < 0.14) {
      ctx.save();
      ctx.globalCompositeOperation = "difference";
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  document.querySelectorAll(".qr-node").forEach(function (node) {
    node.addEventListener("mouseenter", function () {
      triggerSpike(performance.now(), 1.65, 2.0);
    });
  });

  window.addEventListener("resize", resize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", resize);
  }
  resize();
  buildNoiseTile();

  if (prefersReducedMotion) {
    renderFrame(performance.now());
    return;
  }

  let lastTick = 0;
  const FRAME_MS = 1000 / 24;

  function loop(now) {
    if (now - lastTick >= FRAME_MS) {
      lastTick = now;
      renderFrame(now);
    }
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
})();
