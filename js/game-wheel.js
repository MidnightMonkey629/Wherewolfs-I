/*
 * Spin the Wheel - the host fills a wheel and spins it on their phone;
 * the wheel turns on every screen at the same moment and stops on the
 * same slice everywhere. No points.
 *
 * Fairness
 *  * The result is drawn FIRST, with the browser's cryptographic random
 *    generator (crypto.getRandomValues) and rejection sampling, so every
 *    slice has exactly the same chance. The spin is only the show: the
 *    wheel eases out and stops inside the slice that was drawn, never
 *    near its edge, so nobody can argue about a "touching the line" stop.
 *  * All slices are the same size. More chance for something = put it in
 *    twice, visible for everyone.
 *  * The spin (start time, length, angles, result) is stored in the
 *    room, so every phone animates the same thing from the server clock.
 *
 * round = {
 *   items: [string],            2-24 slices
 *   mode: "custom" | "td",      td = the Truth or Dare wheel
 *   tdPrompts: bool,            td: also draw a question / dare
 *   tdTier: "safe"|"medium"|"spicy",
 *   tdUsed: { "<tier>_truth": [idx], ... }   no repeats until all used
 *   angle: number,              where the wheel rests (degrees)
 *   spin: { id, at, dur, from, to, index, items, label, prompt } | null
 *   history: [{ id, label, prompt }]          newest first, max 5
 * }
 */

(function () {
  const MAX_ITEMS = 24;
  const MAX_LEN = 40;
  const HISTORY = 5;
  const START_DELAY = 700; // ms, so every phone has the spin before it starts
  const TIERS = ["safe", "medium", "spicy"];
  const COLORS = ["#1e6fd9", "#d1283c", "#2e8b57", "#e8a33d", "#5b3a8e", "#1c8c86"];

  function S(key, fallback) {
    const path = "games.wheel." + key;
    const v = t(path);
    return v === path ? fallback : v;
  }
  const fmt = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));

  // ---------- fair randomness ----------
  function randInt(n) {
    // uniform 0..n-1: drop the top values that would make some results
    // one step more likely than others
    const limit = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do {
      crypto.getRandomValues(buf);
    } while (buf[0] >= limit);
    return buf[0] % n;
  }
  const rand01 = () => randInt(1000000) / 1000000;

  // ---------- Truth or Dare lists ----------
  let tdData = null;
  let tdLoading = null;
  function loadTd() {
    if (tdData || tdLoading) return tdLoading;
    tdLoading = trackLoad(fetch("data/truthdare-en.json"))
      .then(jsonOrThrow)
      .then((d) => {
        tdData = d;
        return d;
      })
      .catch(() => {
        tdLoading = null;
        return null;
      });
    return tdLoading;
  }
  const isTruth = (label) => /^truth$/i.test(label);
  const isDare = (label) => /^dare$/i.test(label);

  // a question/dare nobody had yet this game (starts over when all are used)
  function drawPrompt(r, label) {
    if (!tdData) return { prompt: null, used: r.tdUsed || {} };
    const kind = isTruth(label) ? "truth" : "dare";
    const tier = TIERS.includes(r.tdTier) ? r.tdTier : "safe";
    const list = (tdData[tier] && tdData[tier][kind]) || [];
    if (!list.length) return { prompt: null, used: r.tdUsed || {} };
    const key = tier + "_" + kind;
    const used = { ...(r.tdUsed || {}) };
    let seen = (used[key] || []).filter((i) => i < list.length);
    if (seen.length >= list.length) seen = [];
    const free = list.map((_, i) => i).filter((i) => !seen.includes(i));
    const pick = free[randInt(free.length)];
    used[key] = seen.concat(pick);
    return { prompt: list[pick], used };
  }

  // ---------- start ----------
  function hostStart(code) {
    Store.patchRoom(code, {
      gameType: "wheel",
      phase: "playing",
      round: { items: [], mode: "custom", tdPrompts: true, tdTier: "safe", tdUsed: {}, angle: 0, spin: null, history: [] },
    });
  }

  // ---------- spin ----------
  function spinning(r) {
    return !!(r.spin && Date.now() < r.spin.at + r.spin.dur);
  }

  // strength 0..1 (how hard the swipe was): only changes how long it turns
  function spin(code, strength) {
    const room = Store.getRoom(code);
    const r = room && room.round;
    if (!r || spinning(r) || (r.items || []).length < 2) return;
    unlockAudio();
    const items = r.items.slice();
    const n = items.length;
    const seg = 360 / n;
    const index = randInt(n);
    // stop somewhere in the middle 70% of the slice
    const offset = seg * (0.15 + 0.7 * rand01());
    const from = ((r.angle || 0) % 360 + 360) % 360;
    // the slice under the pointer (at the top) is the one at -angle
    const target = (360 - (index * seg + offset)) % 360;
    const s = Math.max(0, Math.min(1, strength));
    const turns = 4 + Math.round(s * 4);
    const to = from + turns * 360 + ((target - from + 360) % 360);
    const dur = Math.round(4200 + s * 2800);
    const label = items[index];
    let prompt = null;
    let tdUsed = r.tdUsed || {};
    if (r.mode === "td" && r.tdPrompts && (isTruth(label) || isDare(label))) {
      const d = drawPrompt(r, label);
      prompt = d.prompt;
      tdUsed = d.used;
    }
    const id = Date.now() + "_" + randInt(1000);
    const next = {
      ...r,
      angle: to,
      tdUsed,
      spin: { id, at: Date.now() + START_DELAY, dur, from, to, index, items, label, prompt },
      history: [{ id, label, prompt }].concat(r.history || []).slice(0, HISTORY),
    };
    Store.patchRoom(code, { round: next });
  }

  // ---------- the wheel (one canvas, kept across redraws) ----------
  let wheel = null; // { box, canvas, code, room, raf, lastSlice, landed:Set, lastTick }

  function ensureWheel() {
    if (wheel) return wheel;
    const canvas = el("canvas", { class: "wheel-canvas", "aria-hidden": "true" }, []);
    const pointer = el("div", { class: "wheel-pointer", "aria-hidden": "true" }, []);
    const box = el("div", { class: "wheel-box" }, [canvas, pointer]);
    wheel = { box, canvas, room: null, raf: 0, lastSlice: -1, landed: new Set(), lastTick: 0, size: 0, swipe: null };
    attachSwipe(wheel);
    return wheel;
  }

  function easeOut(p) {
    // quick start, long slow stop
    return 1 - Math.pow(1 - p, 4);
  }

  function angleNow(r) {
    const sp = r.spin;
    if (!sp) return r.angle || 0;
    const now = Date.now();
    if (now <= sp.at) return sp.from;
    if (now >= sp.at + sp.dur) return sp.to;
    return sp.from + (sp.to - sp.from) * easeOut((now - sp.at) / sp.dur);
  }

  function shownItems(r) {
    // during (and after) a spin the wheel shows what was spun
    return r.spin && spinning(r) ? r.spin.items : r.items || [];
  }

  function draw() {
    if (!wheel || !wheel.room) return;
    const r = wheel.room.round;
    const canvas = wheel.canvas;
    const cssSize = Math.max(160, Math.min(440, wheel.box.clientWidth || 300));
    const dpr = window.devicePixelRatio || 1;
    if (wheel.size !== cssSize * dpr) {
      wheel.size = cssSize * dpr;
      canvas.width = canvas.height = cssSize * dpr;
      canvas.style.width = canvas.style.height = cssSize + "px";
    }
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const R = W / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, W);
    const items = shownItems(r);
    const n = items.length;
    const angle = angleNow(r);

    ctx.translate(R, R);
    // outer rim
    ctx.beginPath();
    ctx.arc(0, 0, R - 1 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = "#0d1b2a";
    ctx.fill();
    const rr = R - 8 * dpr;
    if (n < 1) {
      ctx.beginPath();
      ctx.arc(0, 0, rr, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(243,246,248,0.08)";
      ctx.fill();
    } else {
      ctx.save();
      ctx.rotate((angle * Math.PI) / 180);
      const seg = (Math.PI * 2) / n;
      // the same text always gets the same colour (Truth blue, Dare red...)
      const distinct = [];
      items.forEach((it) => !distinct.includes(it) && distinct.push(it));
      const byLabel = distinct.length < n;
      for (let i = 0; i < n; i++) {
        // slice i starts at the top (-90deg) and runs clockwise
        const a0 = -Math.PI / 2 + i * seg;
        let color;
        if (byLabel) {
          color = COLORS[distinct.indexOf(items[i]) % COLORS.length];
        } else {
          color = COLORS[i % COLORS.length];
          if (i === n - 1 && n > 1 && (n - 1) % COLORS.length === 0) color = COLORS[2]; // never two equal neighbours
        }
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, rr, a0, a0 + seg);
        ctx.closePath();
        ctx.fillStyle = n === 1 ? COLORS[0] : color;
        ctx.fill();
        ctx.strokeStyle = "rgba(13,27,42,0.55)";
        ctx.lineWidth = 2 * dpr;
        ctx.stroke();
        // label along the radius
        ctx.save();
        ctx.rotate(a0 + seg / 2);
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#ffffff";
        const fs = Math.max(10, Math.min(22, 150 / Math.max(n, 4) + 6)) * dpr;
        ctx.font = "700 " + fs + "px system-ui, -apple-system, Segoe UI, sans-serif";
        let text = String(items[i]);
        const maxW = rr * 0.72;
        while (text.length > 1 && ctx.measureText(text).width > maxW) text = text.slice(0, -2) + "…";
        ctx.fillText(text, rr - 12 * dpr, 0);
        ctx.restore();
      }
      ctx.restore();
    }
    // hub
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.13, 0, Math.PI * 2);
    ctx.fillStyle = "#f3f6f8";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.06, 0, Math.PI * 2);
    ctx.fillStyle = "#e8a33d";
    ctx.fill();

    // tick when a slice border passes the pointer
    if (n > 1 && r.spin && spinning(r)) {
      const seg = 360 / n;
      const under = Math.floor((((360 - (angle % 360)) % 360) + 360) % 360 / seg);
      if (under !== wheel.lastSlice) {
        if (wheel.lastSlice !== -1) tick();
        wheel.lastSlice = under;
      }
    }
  }

  function loop() {
    wheel.raf = 0;
    if (!wheel.box.isConnected) return;
    draw();
    const r = wheel.room && wheel.room.round;
    if (r && r.spin) {
      if (spinning(r)) {
        wheel.raf = requestAnimationFrame(loop);
      } else if (!wheel.landed.has(r.spin.id)) {
        wheel.landed.add(r.spin.id);
        land();
      }
    }
  }

  function startLoop() {
    if (!wheel.raf) wheel.raf = requestAnimationFrame(loop);
  }

  // the wheel just stopped on this device
  function land() {
    wheel.lastSlice = -1;
    fanfare();
    try {
      if (navigator.vibrate) navigator.vibrate([60, 40, 120]);
    } catch (e) {}
    // show the result card (and confetti) everywhere
    if (typeof render === "function") render();
    const stage = wheel.box.closest(".wheel-stage");
    if (stage && typeof confettiBurst === "function") stage.appendChild(confettiBurst());
  }

  // ---------- sound (Web Audio, no files) ----------
  let audioCtx = null;
  function getAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  function unlockAudio() {
    getAudio();
  }
  // phones may only play sound after a tap somewhere on the page
  ["pointerdown", "touchstart", "keydown"].forEach((ev) =>
    window.addEventListener(ev, () => audioCtx === null && document.querySelector(".wheel-box") && unlockAudio(), { passive: true })
  );
  function tick() {
    const ctx = audioCtx;
    if (!ctx || ctx.state !== "running") return;
    const now = performance.now();
    if (now - wheel.lastTick < 35) return;
    wheel.lastTick = now;
    const t0 = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(1500, t0);
    o.frequency.exponentialRampToValueAtTime(700, t0 + 0.03);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.12, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
    o.connect(g).connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + 0.06);
  }
  function fanfare() {
    const ctx = audioCtx;
    if (!ctx || ctx.state !== "running") return;
    const t0 = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "square";
      const s = t0 + i * 0.09;
      o.frequency.setValueAtTime(f, s);
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.06, s + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, s + (i === 3 ? 0.5 : 0.15));
      o.connect(g).connect(ctx.destination);
      o.start(s);
      o.stop(s + 0.55);
    });
  }

  // ---------- swipe to spin (host only) ----------
  function attachSwipe(w) {
    const c = w.box;
    c.addEventListener("pointerdown", (e) => {
      if (!w.canSpin) return;
      w.swipe = { x: e.clientX, y: e.clientY, t: performance.now() };
      unlockAudio();
    });
    const end = (e) => {
      const s = w.swipe;
      w.swipe = null;
      if (!s || !w.canSpin) return;
      const dt = Math.max(1, performance.now() - s.t);
      const dist = Math.hypot(e.clientX - s.x, e.clientY - s.y);
      if (dist < 30 || dt > 900) return; // a tap or a slow drag is no swipe
      const v = dist / dt; // px per ms
      spin(w.code, (v - 0.3) / 2.2);
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", () => (w.swipe = null));
  }

  // ---------- shared pieces ----------
  function stageFor(room, container, canSpin) {
    const w = ensureWheel();
    w.room = room;
    w.code = room.code;
    w.canSpin = canSpin;
    const r = room.round;
    // a spin that ended before this screen opened: no party, just the result
    if (r.spin && !spinning(r) && !w.landed.has(r.spin.id) && w.raf === 0 && !w.seen) w.landed.add(r.spin.id);
    w.seen = true;
    w.box.classList.toggle("can-spin", !!canSpin);
    const stage = el("div", { class: "host-stage wheel-stage" }, [w.box]);
    container.appendChild(stage);
    // draw once now that the box has a size, then animate if needed
    requestAnimationFrame(() => {
      draw();
      if (r.spin && (spinning(r) || !w.landed.has(r.spin.id))) startLoop();
    });
    return stage;
  }

  function resultCard(r) {
    const sp = r.spin;
    if (!sp || spinning(r)) return null;
    return el("div", { class: "card wheel-result" }, [
      el("div", { class: "wheel-result-label" }, [sp.label]),
      sp.prompt ? el("p", { class: "wheel-result-prompt" }, [sp.prompt]) : null,
    ]);
  }

  function historyList(r) {
    const cur = r.spin && spinning(r) ? r.spin.id : null;
    const list = (r.history || []).filter((h) => h.id !== cur);
    if (!list.length) return null;
    return el("div", { class: "card wheel-history" }, [
      el("div", { class: "field-label" }, [S("history", "Last spins")]),
      el(
        "ol",
        {},
        list.map((h) => el("li", {}, [el("strong", {}, [h.label]), h.prompt ? el("span", {}, [" · " + h.prompt]) : null]))
      ),
    ]);
  }

  // ---------- host ----------
  function setRound(code, partial) {
    const room = Store.getRoom(code);
    if (!room || !room.round) return;
    Store.patchRoom(code, { round: { ...room.round, ...partial } });
  }

  function editor(room, helpers) {
    const code = room.code;
    const r = room.round;
    const busy = spinning(r);
    const items = r.items || [];
    const box = el("div", { class: "card stack wheel-editor" }, []);
    box.appendChild(el("div", { class: "field-label" }, [fmt(S("onWheel", "On the wheel ({n})"), { n: items.length })]));

    const chips = el("div", { class: "wheel-chips" }, []);
    items.forEach((it, i) =>
      chips.appendChild(
        el("span", { class: "wheel-chip" }, [
          it,
          busy
            ? null
            : el("button", {
                class: "wheel-chip-x",
                "aria-label": S("remove", "Remove") + " " + it,
                onclick: () => {
                  const next = items.slice();
                  next.splice(i, 1);
                  setRound(code, { items: next, mode: "custom" });
                  helpers.rerender();
                },
              }, ["✕"]),
        ])
      )
    );
    if (!items.length) chips.appendChild(el("p", { class: "center-note" }, [S("empty", "Nothing on the wheel yet.")]));
    box.appendChild(chips);

    const input = el("input", { type: "text", class: "input", maxlength: String(MAX_LEN), placeholder: S("addPlaceholder", "Add something…") }, []);
    const add = () => {
      const v = input.value.trim().slice(0, MAX_LEN);
      if (!v) return;
      const cur = (Store.getRoom(code).round.items || []).slice();
      if (cur.length >= MAX_ITEMS) return;
      cur.push(v);
      input.value = "";
      setRound(code, { items: cur, mode: "custom" });
      helpers.rerender();
      setTimeout(() => {
        const again = document.querySelector(".wheel-editor input");
        if (again) again.focus();
      }, 0);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        add();
      }
    });
    const full = items.length >= MAX_ITEMS;
    if (busy) input.disabled = true;
    box.appendChild(
      el("div", { class: "wheel-add" }, [
        input,
        el("button", { class: "btn secondary", onclick: add, ...(busy || full ? { disabled: "" } : {}) }, [S("add", "Add")]),
      ])
    );
    if (full) box.appendChild(el("p", { class: "center-note" }, [fmt(S("full", "The wheel is full ({n} max)."), { n: MAX_ITEMS })]));

    const names = Object.values(room.players || {})
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))
      .map((p) => p.name)
      .slice(0, MAX_ITEMS);
    const quick = el("div", { class: "wheel-quick" }, [
      el("button", {
        class: "btn ghost",
        ...(busy || names.length < 1 ? { disabled: "" } : {}),
        onclick: () => {
          setRound(code, { items: names, mode: "custom" });
          helpers.rerender();
        },
      }, [S("playerNames", "Player names")]),
      el("button", {
        class: "btn ghost",
        ...(busy ? { disabled: "" } : {}),
        onclick: () => {
          loadTd();
          // 10 slices, Truth and Dare taking turns: still 50/50, but it
          // looks and feels more like a real wheel than two halves
          const td = [];
          for (let k = 0; k < 5; k++) td.push(S("truth", "Truth"), S("dare", "Dare"));
          setRound(code, { items: td, mode: "td" });
          helpers.rerender();
        },
      }, [S("truthOrDare", "Truth or Dare")]),
      el("button", {
        class: "btn ghost",
        ...(busy || !items.length ? { disabled: "" } : {}),
        onclick: () => {
          setRound(code, { items: [], mode: "custom" });
          helpers.rerender();
        },
      }, [S("clear", "Clear")]),
    ]);
    box.appendChild(quick);

    if (r.mode === "td") box.appendChild(tdOptions(room, helpers, busy));
    return box;
  }

  function tdOptions(room, helpers, busy) {
    const code = room.code;
    const r = room.round;
    const wrap = el("div", { class: "wheel-td stack" }, []);
    const on = r.tdPrompts !== false;
    const sw = el("div", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", tabindex: "0" }, [
      el("div", { class: "knob" }, []),
    ]);
    const flip = () => {
      if (busy) return;
      setRound(code, { tdPrompts: !on });
      helpers.rerender();
    };
    sw.addEventListener("click", flip);
    sw.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), flip()));
    wrap.appendChild(el("div", { class: "toggle-row" }, [el("span", {}, [S("tdPrompts", "Also give a question or dare")]), sw]));
    if (on) {
      const tiers = el("div", { class: "wheel-tiers" }, []);
      TIERS.forEach((tier) =>
        tiers.appendChild(
          el("button", {
            class: "btn" + ((r.tdTier || "safe") === tier ? "" : " secondary"),
            ...(busy ? { disabled: "" } : {}),
            onclick: () => {
              setRound(code, { tdTier: tier });
              helpers.rerender();
            },
          }, [S("tier." + tier, tier[0].toUpperCase() + tier.slice(1))])
        )
      );
      wrap.appendChild(tiers);
      wrap.appendChild(el("p", { class: "center-note" }, [S("tdHint", "No repeats until every question or dare of this level has been used.")]));
    } else {
      wrap.appendChild(el("p", { class: "center-note" }, [S("tdSimpleHint", "Just Truth or Dare: the group makes up the question or the dare.")]));
    }
    return wrap;
  }

  function renderHost(container, room, helpers) {
    container.innerHTML = "";
    const r = room.round;
    if (r.mode === "td") loadTd();
    const busy = spinning(r);
    const enough = (r.items || []).length >= 2;
    stageFor(room, container, enough && !busy);
    const res = resultCard(r);
    if (res) container.appendChild(res);
    const spinBtn = el("button", {
      class: "btn full wheel-spin",
      ...(busy || !enough ? { disabled: "" } : {}),
      onclick: () => spin(room.code, 0.5),
    }, [busy ? S("spinning", "Spinning…") : S("spin", "Spin!")]);
    container.appendChild(spinBtn);
    container.appendChild(
      el("p", { class: "center-note" }, [enough ? S("swipeHint", "Or swipe across the wheel: the harder you swipe, the longer it turns.") : S("needTwo", "Put at least 2 things on the wheel.")])
    );
    container.appendChild(editor(room, helpers));
    const hist = historyList(r);
    if (hist) container.appendChild(hist);
  }

  // ---------- players ----------
  function renderPlayer(container, room) {
    container.innerHTML = "";
    const r = room.round;
    stageFor(room, container, false);
    const res = resultCard(r);
    if (res) container.appendChild(res);
    else if (!spinning(r))
      container.appendChild(
        el("p", { class: "center-note" }, [(r.items || []).length >= 2 ? S("waitSpin", "Waiting for the host to spin…") : S("waitFill", "The host is filling the wheel…")])
      );
    const hist = historyList(r);
    if (hist) container.appendChild(hist);
  }

  function cleanup() {
    if (wheel && wheel.raf) cancelAnimationFrame(wheel.raf);
    wheel = null;
  }

  Games.wheel = {
    id: "wheel",
    oneScreen: true, // the host spins on their own phone, even when playing along
    meta: () => ({
      title: S("title", "Spin the Wheel"),
      subtitle: S("subtitle", "Fill it, spin it, no arguing"),
      difficulty: S("difficulty", "Green run"),
      markerColor: "gold",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    cleanup,
    _test: { randInt, spin, angleNow, shownItems },
  };
})();
