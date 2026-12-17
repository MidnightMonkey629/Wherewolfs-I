/*
 * Flying Snowball: a hidden-timer party prop, not a scored game. The
 * shared screen shows an original "flying snowball shot" illustration
 * (a tumbler of bubbly drink with a frosted white snowball sunk in it,
 * plus small wing flourishes) rather than a literal bomb or any real
 * drink's branding. While it ticks, the group plays whatever
 * real-life dice game they like; when it goes off, everyone drinks.
 * Nobody - not even the host's own screen - ever shows a countdown or
 * number, by design: that is the entire point. Players' phones don't
 * need to do anything for this one; only the shared host screen ticks
 * and bangs.
 *
 * round = { phase: "ticking" | "exploded", startedAt, durationMs }
 * settings.bombTickStyle: "constant" (default, fair - same tempo all
 *   the way through) | "accelerating" (speeds up as it goes - some
 *   tables like the extra tension, even though it gives a rough hint
 *   of proximity; it's the host's call, offered as an option).
 *
 * All the ticking/explosion sound is synthesised with the Web Audio
 * API rather than any real audio file - both so no network asset is
 * needed and so nothing copyrighted (an actual song) ever ships here.
 * If the browser has no Web Audio support at all, the round still
 * runs on its hidden timer, just silently.
 */

(function () {
  // settings.bombMaxSec: 300 (default) or 180 - the hidden timer goes
  // off at a random moment between 60 s and that maximum.
  const MIN_MS = 60 * 1000;
  function maxSec(settings) {
    return settings && settings.bombMaxSec === 180 ? 180 : 300;
  }

  function randomDurationMs(settings) {
    const max = maxSec(settings) * 1000;
    return MIN_MS + Math.random() * (max - MIN_MS);
  }

  function hostStart(code) {
    const room = Store.getRoom(code);
    Store.patchRoom(code, {
      gameType: "bomb",
      phase: "playing",
      round: { phase: "ticking", startedAt: Date.now(), durationMs: randomDurationMs(room.settings) },
    });
  }

  // ---------- sound (Web Audio, synthesised - no audio files) ----------

  let audioCtx = null;
  function getAudioCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  // A soft, low "tock" - a short filtered noise click plus a low sine
  // body - instead of a bright square-wave beep. Nerve-wracking from
  // repetition, not from being harsh on the ear.
  function playTick(ctx) {
    const t0 = ctx.currentTime;

    const clickDur = 0.035;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * clickDur));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 3);
    }
    const click = ctx.createBufferSource();
    click.buffer = buffer;
    const bandpass = ctx.createBiquadFilter();
    bandpass.type = "bandpass";
    bandpass.frequency.setValueAtTime(900, t0);
    bandpass.Q.setValueAtTime(2.4, t0);
    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.19, t0);
    clickGain.gain.exponentialRampToValueAtTime(0.0005, t0 + clickDur);
    click.connect(bandpass).connect(clickGain).connect(ctx.destination);
    click.start(t0);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(560, t0);
    oscGain.gain.setValueAtTime(0.0001, t0);
    oscGain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.004);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.07);
    osc.connect(oscGain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.09);
  }

  // A very quiet, unchanging low drone under the ticking - builds dread
  // without changing over time, so (unlike the tick tempo) it can never
  // hint at how much longer is left.
  let droneOsc = null;
  let droneGain = null;
  function startDrone(ctx) {
    stopDrone();
    droneOsc = ctx.createOscillator();
    droneGain = ctx.createGain();
    droneOsc.type = "sine";
    droneOsc.frequency.setValueAtTime(58, ctx.currentTime);
    droneGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    droneGain.gain.linearRampToValueAtTime(0.045, ctx.currentTime + 2.5);
    droneOsc.connect(droneGain).connect(ctx.destination);
    droneOsc.start();
  }
  function stopDrone() {
    if (droneGain) {
      const g = droneGain;
      const o = droneOsc;
      try {
        const now = g.context.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.linearRampToValueAtTime(0.0001, now + 0.4);
      } catch (e) {}
      setTimeout(() => {
        try {
          o.stop();
        } catch (e) {}
      }, 450);
    }
    droneOsc = null;
    droneGain = null;
  }

  // A bigger, bassier bang with a simple delay/feedback echo tail.
  function playExplosion(ctx) {
    const now = ctx.currentTime;
    const dur = 1.1;

    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 2);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2600, now);
    filter.frequency.exponentialRampToValueAtTime(70, now + dur);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.85, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    const thump1 = ctx.createOscillator();
    const thump1Gain = ctx.createGain();
    thump1.type = "sine";
    thump1.frequency.setValueAtTime(140, now);
    thump1.frequency.exponentialRampToValueAtTime(35, now + 0.5);
    thump1Gain.gain.setValueAtTime(0.9, now);
    thump1Gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);

    const thump2 = ctx.createOscillator();
    const thump2Gain = ctx.createGain();
    thump2.type = "sine";
    thump2.frequency.setValueAtTime(55, now + 0.03);
    thump2.frequency.exponentialRampToValueAtTime(28, now + 0.9);
    thump2Gain.gain.setValueAtTime(0.0001, now);
    thump2Gain.gain.exponentialRampToValueAtTime(0.75, now + 0.05);
    thump2Gain.gain.exponentialRampToValueAtTime(0.001, now + 1.0);

    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);
    noise.connect(filter).connect(noiseGain).connect(dryBus);
    thump1.connect(thump1Gain).connect(dryBus);
    thump2.connect(thump2Gain).connect(dryBus);
    dryBus.connect(ctx.destination);

    // Echo: a delay line with filtered feedback, so each repeat is a
    // little darker and quieter than the last.
    const delay = ctx.createDelay(1.0);
    delay.delayTime.setValueAtTime(0.18, now);
    const echoFilter = ctx.createBiquadFilter();
    echoFilter.type = "lowpass";
    echoFilter.frequency.setValueAtTime(1800, now);
    const feedback = ctx.createGain();
    feedback.gain.setValueAtTime(0.38, now);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.55, now);

    dryBus.connect(delay);
    delay.connect(echoFilter);
    echoFilter.connect(wetGain);
    echoFilter.connect(feedback);
    feedback.connect(delay);
    wetGain.connect(ctx.destination);

    noise.start(now);
    thump1.start(now);
    thump1.stop(now + 0.65);
    thump2.start(now + 0.03);
    thump2.stop(now + 1.05);
  }

  // ---------- ticking lifecycle ----------
  //
  // renderHost gets called again on every unrelated room change (a
  // player joining, the tick-style toggle, polling noise), so starting
  // the audio/timeout machinery has to be a no-op when the round
  // that's already running is the same one - keyed off round.startedAt,
  // the same pattern as the shared countdown bar in app.js.

  let bombState = null; // { startedAt, tickTimeoutId, explodeTimeoutId, stopped }

  function teardownBomb() {
    if (bombState) {
      bombState.stopped = true;
      if (bombState.tickTimeoutId) clearTimeout(bombState.tickTimeoutId);
      if (bombState.explodeTimeoutId) clearTimeout(bombState.explodeTimeoutId);
    }
    bombState = null;
    stopDrone();
  }

  function ensureBombRunning(room, helpers) {
    if (bombState && bombState.startedAt === room.round.startedAt && !bombState.stopped) return;
    teardownBomb();
    const ctx = getAudioCtx();
    const style = room.settings.bombTickStyle || "constant";
    const state = { startedAt: room.round.startedAt, stopped: false };
    bombState = state;

    if (ctx) {
      startDrone(ctx);
      (function loop() {
        if (state.stopped) return;
        playTick(ctx);
        const elapsed = Date.now() - state.startedAt;
        const frac = Math.min(1, elapsed / room.round.durationMs);
        const interval = style === "accelerating" ? 650 - frac * 500 : 550;
        state.tickTimeoutId = setTimeout(loop, Math.max(120, interval));
      })();
    }

    const remaining = Math.max(0, room.round.durationMs - (Date.now() - room.round.startedAt));
    state.explodeTimeoutId = setTimeout(() => {
      if (state.stopped) return;
      state.stopped = true;
      if (state.tickTimeoutId) clearTimeout(state.tickTimeoutId);
      stopDrone();
      const ctx2 = getAudioCtx();
      if (ctx2) playExplosion(ctx2);
      helpers.nextStep({ round: { ...room.round, phase: "exploded" } });
      helpers.rerender();
    }, remaining);
  }

  // Pre-game rules screen (see app.js) - same single toggle as
  // tickStyleToggle below, just set once before the round starts
  // instead of mid-round.
  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    // how long the hidden timer can run
    const range = document.createElement("div");
    range.className = "card";
    range.style.marginBottom = "0.75rem";
    const rl = document.createElement("div");
    rl.className = "field-label";
    rl.textContent = t("games.bomb.rangeLabel");
    range.appendChild(rl);
    const opts = document.createElement("div");
    opts.style.cssText = "display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.6rem;";
    [300, 180].forEach((sec) => {
      const b = document.createElement("button");
      b.className = "btn" + (maxSec(settings) === sec ? "" : " secondary");
      b.textContent = t("games.bomb.range" + sec);
      b.onclick = () => {
        settings.bombMaxSec = sec;
        rerender();
      };
      opts.appendChild(b);
    });
    range.appendChild(opts);
    container.appendChild(range);

    const row = document.createElement("div");
    row.className = "toggle-row card";
    const label = document.createElement("span");
    label.textContent = t("games.bomb.tickStyleLabel");
    const on = settings.bombTickStyle === "accelerating";
    const sw = document.createElement("div");
    sw.className = "switch" + (on ? " on" : "");
    sw.appendChild(document.createElement("div")).className = "knob";
    sw.onclick = () => {
      settings.bombTickStyle = on ? "constant" : "accelerating";
      rerender();
    };
    row.appendChild(label);
    row.appendChild(sw);
    container.appendChild(row);
  }

  function tickStyleToggle(room, helpers) {
    const row = document.createElement("div");
    row.className = "toggle-row card";
    row.style.marginBottom = "1rem";
    const label = document.createElement("span");
    label.textContent = t("games.bomb.tickStyleLabel");
    const on = room.settings.bombTickStyle === "accelerating";
    const sw = document.createElement("div");
    sw.className = "switch" + (on ? " on" : "");
    sw.appendChild(document.createElement("div")).className = "knob";
    sw.onclick = () => {
      helpers.nextStep({
        settings: { ...room.settings, bombTickStyle: on ? "constant" : "accelerating" },
      });
      helpers.rerender();
    };
    row.appendChild(label);
    row.appendChild(sw);
    return row;
  }

  // The calm/ticking state: an original "flying snowball shot" - a wide
  // tumbler glass of pale, bubbly drink with a frosted white snowball
  // sphere sunk in it (echoing a real drink's glass-plus-bottle shape
  // as a composition reference only) and a couple of small wing
  // flourishes for the "flying" part. No deer, no antlers, no bottle
  // shape, no label, no real brand's logo or colours copied anywhere -
  // just an original drink-themed illustration fitting this app's
  // ski/chalet setting.
  function bombSvg(exploded) {
    const wrap = document.createElement("div");
    wrap.innerHTML = exploded
      ? '<svg viewBox="0 0 120 140">' +
        '<circle cx="60" cy="76" r="30" fill="var(--lift-gold)"/>' +
        '<path d="M60 16 L68 38 L52 38 Z" fill="var(--lift-gold)"/>' +
        '<path d="M18 38 L42 54 M102 38 L78 54 M10 76 L36 76 M110 76 L84 76 M30 110 L46 92 M90 110 L74 92" ' +
        'stroke="var(--lift-gold)" stroke-width="4" stroke-linecap="round"/>' +
        "</svg>"
      : '<svg viewBox="0 0 120 140">' +
        "<defs>" +
        '<linearGradient id="bombLiquid" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#fbe9b0"/>' +
        '<stop offset="100%" stop-color="#dfa94a"/>' +
        "</linearGradient>" +
        "</defs>" +
        '<g fill="#f3f6f8" opacity="0.85">' +
        '<path d="M26 70 C12 64 3 72 1 85 C12 81 21 83 29 90 C22 81 24 77 26 70 Z"/>' +
        '<path d="M94 70 C108 64 117 72 119 85 C108 81 99 83 91 90 C98 81 96 77 94 70 Z"/>' +
        "</g>" +
        '<path d="M26 38 L94 38 L80 112 L40 112 Z" fill="rgba(255,255,255,0.05)" stroke="#f3f6f8" stroke-width="2.5"/>' +
        '<path d="M30 50 C45 46 75 46 90 50 L79 108 L41 108 Z" fill="url(#bombLiquid)"/>' +
        '<circle cx="48" cy="60" r="1.4" fill="#fff8e6" opacity="0.8"/>' +
        '<circle cx="69" cy="56" r="1.1" fill="#fff8e6" opacity="0.7"/>' +
        '<circle cx="39" cy="80" r="1.2" fill="#fff8e6" opacity="0.7"/>' +
        '<circle cx="73" cy="90" r="1.3" fill="#fff8e6" opacity="0.6"/>' +
        '<circle cx="60" cy="97" r="1" fill="#fff8e6" opacity="0.6"/>' +
        '<circle cx="52" cy="92" r="0.9" fill="#fff8e6" opacity="0.5"/>' +
        '<circle cx="60" cy="78" r="17" fill="#f3f6f8"/>' +
        '<circle cx="54" cy="71" r="4" fill="#ffffff" opacity="0.75"/>' +
        '<path d="M45 78 A15 15 0 0 0 75 78" stroke="var(--lift-gold)" stroke-width="2" fill="none" opacity="0.85"/>' +
        '<path d="M28 39 L92 39" stroke="#ffffff" stroke-width="1.5" opacity="0.5"/>' +
        '<g stroke="#f3f6f8" stroke-width="1.6" stroke-linecap="round" opacity="0.8">' +
        '<path d="M84 28 L84 38 M79 30.5 L89 35.5 M89 30.5 L79 35.5"/>' +
        "</g>" +
        "</svg>";
    return wrap.firstChild;
  }

  function renderHost(container, room, helpers) {
    if (room.round.phase === "ticking") {
      ensureBombRunning(room, helpers);
    } else {
      teardownBomb();
    }

    container.innerHTML = "";
    container.appendChild(tickStyleToggle(room, helpers));

    const exploded = room.round.phase === "exploded";
    const stage = document.createElement("div");
    stage.className = "host-stage bomb-stage " + (exploded ? "exploded" : "ticking");

    const visual = document.createElement("div");
    visual.className = "bomb-visual " + (exploded ? "exploded" : "ticking");
    visual.appendChild(bombSvg(exploded));
    stage.appendChild(visual);

    const title = document.createElement("div");
    title.className = "prompt";
    title.style.fontSize = "1.5rem";
    title.textContent = exploded ? t("games.bomb.explodedTitle") : t("games.bomb.title");
    stage.appendChild(title);

    const hint = document.createElement("p");
    hint.className = "center-note";
    hint.textContent = exploded ? t("games.bomb.explodedHint") : t("games.bomb.armedHint");
    stage.appendChild(hint);

    container.appendChild(stage);

    if (exploded) {
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("games.bomb.newRound");
      btn.onclick = () => {
        helpers.nextStep({
          round: { phase: "ticking", startedAt: Date.now(), durationMs: randomDurationMs(room.settings) },
        });
        helpers.rerender();
      };
      container.appendChild(btn);
    }
  }

  function renderPlayer(container) {
    container.innerHTML = "";
    const note = document.createElement("p");
    note.className = "center-note";
    note.style.marginTop = "2rem";
    note.textContent = t("games.bomb.playerIdle");
    container.appendChild(note);
  }

  Games.bomb = {
    id: "bomb",
    oneScreen: true, // the phone itself is passed around
    meta: () => ({
      title: t("games.bomb.title"),
      subtitle: t("games.bomb.subtitle"),
      difficulty: t("games.bomb.difficulty"),
      markerColor: "black",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
    cleanup: teardownBomb,
  };
})();
