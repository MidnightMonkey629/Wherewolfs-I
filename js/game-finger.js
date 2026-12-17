/*
 * Finger Roulette - everyone puts a finger on one screen, the game picks.
 *
 * Runs locally on whichever device shows it (host screen or a phone):
 * there is nothing to sync, every finger lives on the same glass.
 *
 * Settings (rules screen):
 *   fingerMode  "pick" | "teams"
 *   fingerCount pick: 1-9 winners, teams: 2-5 teams
 *   There is no player count: the game simply waits until there is at
 *   least one finger more than the number of winners (or teams).
 *   fingerDraw  "random" | "winner"
 *     "winner" quietly picks the finger(s) that touched down first.
 *     The rules screen shows no explanation on purpose.
 *
 * Touch handling uses Pointer Events (multi-touch on iOS and Android,
 * one mouse pointer on a laptop). While any finger is down we set
 * window.__pisteNightSuspendRender so the room poll can't redraw the
 * screen from under the fingers (same trick as the drawing game).
 */

(function () {
  const COLORS = ["#ff5a6e", "#3fb6ff", "#ffd23f", "#4ade80", "#c084fc", "#ff9f43", "#2dd4bf", "#f472b6", "#a3e635", "#60a5fa"];
  const TEAM_COLORS = ["#ff5a6e", "#3fb6ff", "#ffd23f", "#4ade80", "#c084fc"];
  const HOLD_MS = 2500;
  // how long the result stays up after the last finger lifts:
  // teams need time to see who goes with whom, a winner is clear at once
  const RESULT_MS = { teams: 5000, pick: 900 };

  let state = null; // the one live picker on this device

  function S(key, fallback) {
    const path = "games.finger." + key;
    const v = t(path);
    return v === path ? fallback : v;
  }

  function settingsOf(room) {
    const s = room.settings || {};
    const mode = s.fingerMode === "teams" ? "teams" : "pick";
    const max = mode === "teams" ? 5 : 9;
    const min = mode === "teams" ? 2 : 1;
    const count = Math.max(min, Math.min(max, s.fingerCount || (mode === "teams" ? 2 : 1)));
    return { mode, count, draw: mode === "pick" && s.fingerDraw === "winner" ? "winner" : "random" };
  }

  function needed(cfg) {
    return cfg.count + 1; // always more fingers than winners/teams
  }

  // ---------- picking ----------
  function shuffle(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function choose(fingers, cfg) {
    const list = Array.from(fingers.values());
    if (cfg.mode === "teams") {
      const teams = {};
      shuffle(list).forEach((f, i) => (teams[f.id] = i % cfg.count));
      return { teams };
    }
    const ordered = cfg.draw === "winner" ? list.slice().sort((a, b) => a.downAt - b.downAt) : shuffle(list);
    return { winners: ordered.slice(0, cfg.count).map((f) => f.id) };
  }

  // ---------- the live picker ----------
  function mount(container, room, isHost) {
    const cfg = settingsOf(room);
    if (state && state.area.isConnected && state.code === room.code && JSON.stringify(state.cfg) === JSON.stringify(cfg)) {
      // keep the running picker (and any fingers on it); just move it here
      if (state.wrap.parentNode !== container) {
        container.innerHTML = "";
        container.appendChild(state.wrap);
      }
      return;
    }
    teardown();
    container.innerHTML = "";

    const area = el("div", { class: "fr-area", role: "application", "aria-label": S("aria", "Finger picker: put your fingers on the screen") }, []);
    const msg = el("div", { class: "fr-msg" }, []);
    const sub = el("div", { class: "fr-sub" }, []);
    area.appendChild(el("div", { class: "fr-center" }, [msg, sub]));
    // Back/Settings sit at the bottom of the play area and hide as soon as
    // a finger touches down; they come back once every finger is lifted.
    if (isHost) area.appendChild(topBar(room.code));
    const wrap = el("div", { class: "fr-wrap" }, [area]);
    container.appendChild(wrap);

    state = { code: room.code, cfg, area, wrap, msg, sub, fingers: new Map(), phase: "waiting", timer: null, colorIdx: 0, roomJson: JSON.stringify(room) };
    setMessage();

    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onUp);
    area.addEventListener("lostpointercapture", onUp);
    area.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  function setMessage() {
    const { cfg, fingers, phase, msg, sub } = state;
    const need = needed(cfg);
    if (phase === "chosen") return;
    if (!fingers.size) {
      msg.textContent = S("put", "Everyone, put a finger on the screen");
      sub.textContent =
        cfg.mode === "teams"
          ? fmtS("subTeams", "Making {n} teams", { n: cfg.count })
          : cfg.count === 1
            ? S("subOne", "Picking 1 winner")
            : fmtS("subMany", "Picking {n} winners", { n: cfg.count });
    } else if (fingers.size < need) {
      msg.textContent = fmtS("more", "{n} more…", { n: need - fingers.size });
      sub.textContent = S("keep", "Keep your fingers still");
    } else {
      msg.textContent = "";
      sub.textContent = "";
    }
  }
  function fmtS(key, fallback, vars) {
    return S(key, fallback).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }

  function point(e) {
    const r = state.area.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onDown(e) {
    if (!state) return;
    if (e.target.closest && e.target.closest(".fr-bar")) return; // a tap on Back/Settings is not a finger
    if (state.phase === "chosen") return;
    e.preventDefault();
    state.area.classList.add("fr-busy");
    try {
      state.area.setPointerCapture(e.pointerId);
    } catch (err) {}
    const p = point(e);
    const color = COLORS[state.colorIdx++ % COLORS.length];
    const dot = el("div", { class: "fr-dot", style: "--c:" + color }, [
      el("div", { class: "fr-ring", html: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" pathLength="100"/></svg>' }, []),
    ]);
    dot.style.transform = `translate(${p.x}px, ${p.y}px)`;
    state.area.appendChild(dot);
    state.fingers.set(e.pointerId, { id: e.pointerId, x: p.x, y: p.y, downAt: performance.now(), color, dot });
    window.__pisteNightSuspendRender = true;
    changed();
  }

  function onMove(e) {
    if (!state) return;
    const f = state.fingers.get(e.pointerId);
    if (!f) return;
    e.preventDefault();
    const p = point(e);
    f.x = p.x;
    f.y = p.y;
    f.dot.style.transform = `translate(${p.x}px, ${p.y}px)` + (f.dot.dataset.scale ? ` scale(${f.dot.dataset.scale})` : "");
  }

  function onUp(e) {
    if (!state) return;
    const f = state.fingers.get(e.pointerId);
    if (!f) return;
    state.fingers.delete(e.pointerId);
    if (state.phase === "chosen") {
      if (!state.fingers.size) {
        // teams stay up 5 s so everyone can see who goes with whom
        state.area.classList.remove("fr-busy");
        clearTimeout(state.resetTimer);
        state.resetTimer = setTimeout(reset, RESULT_MS[state.cfg.mode]);
      }
      return;
    }
    f.dot.classList.add("fr-gone");
    setTimeout(() => f.dot.remove(), 250);
    changed();
  }

  // any change in the set of fingers restarts the hold timer
  function changed() {
    clearTimeout(state.timer);
    state.area.classList.remove("fr-counting");
    state.fingers.forEach((f) => f.dot.classList.remove("fr-counting"));
    setMessage();
    if (!state.fingers.size) {
      state.area.classList.remove("fr-busy");
      window.__pisteNightSuspendRender = false;
      catchUp();
      return;
    }
    if (state.fingers.size >= needed(state.cfg)) {
      // restart the ring animation on every dot
      state.fingers.forEach((f) => {
        void f.dot.offsetWidth;
        f.dot.classList.add("fr-counting");
      });
      state.timer = setTimeout(pick, HOLD_MS);
    }
  }

  function pick() {
    if (!state || state.fingers.size < needed(state.cfg)) return;
    state.phase = "chosen";
    const result = choose(state.fingers, state.cfg);
    state.area.classList.add("fr-chosen");
    state.msg.textContent = "";
    state.sub.textContent = "";
    if (result.teams) {
      state.fingers.forEach((f) => {
        const team = result.teams[f.id];
        f.dot.classList.remove("fr-counting");
        f.dot.classList.add("fr-team");
        f.dot.style.setProperty("--c", TEAM_COLORS[team]);
        f.dot.appendChild(el("span", { class: "fr-label" }, [String(team + 1)]));
      });
      state.msg.textContent = S("teamsDone", "Teams are set!");
    } else {
      const first = state.fingers.get(result.winners[0]);
      state.fingers.forEach((f) => {
        f.dot.classList.remove("fr-counting");
        const win = result.winners.includes(f.id);
        f.dot.classList.add(win ? "fr-win" : "fr-lose");
        if (win) {
          f.dot.dataset.scale = "1.25";
          f.dot.style.transform = `translate(${f.x}px, ${f.y}px) scale(1.25)`;
        }
      });
      // flood the screen from the (first) winner
      const flood = el("div", { class: "fr-flood", style: `--c:${first.color}; left:${first.x}px; top:${first.y}px` }, []);
      state.area.insertBefore(flood, state.area.firstChild);
    }
    if (navigator.vibrate) {
      try {
        navigator.vibrate(180);
      } catch (e) {}
    }
  }

  function reset() {
    if (!state || state.fingers.size) return;
    state.phase = "waiting";
    state.colorIdx = 0;
    state.area.classList.remove("fr-chosen", "fr-counting");
    state.area.querySelectorAll(".fr-dot, .fr-flood").forEach((n) => n.remove());
    window.__pisteNightSuspendRender = false;
    setMessage();
    catchUp();
  }

  // if the room changed while fingers were down (render was suspended),
  // redraw now so this device doesn't miss e.g. the host ending the game
  function catchUp() {
    if (!state) return;
    const room = Store.getRoom(state.code);
    if (room && JSON.stringify(room) !== state.roomJson) {
      state.roomJson = JSON.stringify(room);
      render();
    }
  }

  function teardown() {
    if (state) {
      clearTimeout(state.timer);
      clearTimeout(state.resetTimer);
    }
    state = null;
    window.__pisteNightSuspendRender = false;
  }

  // Back = to the game menu; Settings = straight to this game's rules
  // screen. Both live on the host device, which owns the rules screen.
  function topBar(code) {
    const leave = (toSettings) => {
      teardown();
      configuringGameId = toSettings ? "finger" : null;
      if (toSettings) pendingSettings = { ...Store.getRoom(code).settings };
      Store.patchRoom(code, { phase: "lobby", gameType: null, round: null });
      render();
    };
    return el("div", { class: "fr-bar" }, [
      el("button", { class: "btn secondary", onclick: () => leave(false), "aria-label": S("back", "Back to the menu") }, ["← " + S("backShort", "Back")]),
      el("button", { class: "btn secondary", onclick: () => leave(true), "aria-label": S("settings", "Settings") }, [
        el("span", { class: "fr-gear", html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>' }, []),
        S("settings", "Settings"),
      ]),
    ]);
  }

  // ---------- rules ----------
  function choiceRow(label, options, value, onPick) {
    return el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
      el("div", { class: "field-label" }, [label]),
      el(
        "div",
        { class: "fr-choices" },
        options.map(([val, text]) =>
          el("button", { class: "btn" + (val === value ? "" : " secondary"), onclick: () => onPick(val) }, [text])
        )
      ),
    ]);
  }

  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    const cfg = settingsOf({ settings });
    if (cfg.mode === "pick") {
      container.appendChild(
        choiceRow(S("rules.howMany", "How many winners?"), [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, String(n)]), cfg.count, (v) => {
          settings.fingerCount = v;
          rerender();
        })
      );
      container.appendChild(
        choiceRow(S("rules.draw", "Draw"), [["random", S("rules.random", "Random")], ["winner", S("rules.winner", "Winner")]], cfg.draw, (v) => {
          settings.fingerDraw = v;
          rerender();
        })
      );
    } else {
      container.appendChild(
        choiceRow(S("rules.howManyTeams", "How many teams?"), [2, 3, 4, 5].map((n) => [n, String(n)]), cfg.count, (v) => {
          settings.fingerCount = v;
          rerender();
        })
      );
    }
    container.appendChild(
      choiceRow(S("rules.mode", "Or make teams instead?"), [["pick", S("rules.pick", "Pick winners")], ["teams", S("rules.teams", "Make teams")]], cfg.mode, (v) => {
        settings.fingerMode = v;
        settings.fingerCount = v === "teams" ? 2 : 1;
        rerender();
      })
    );
    container.appendChild(
      el("p", { class: "center-note" }, [S("rules.hint", "Anyone who wants to join just puts a finger on the screen. Put the phone or tablet in the middle of the table.")])
    );
  }

  function hostStart(code) {
    Store.patchRoom(code, { gameType: "finger", phase: "playing", round: { startedAt: Date.now() } });
  }

  Games.finger = {
    id: "finger",
    oneScreen: true, // everyone plays on the same device
    meta: () => ({
      title: S("title", "Finger Roulette"),
      subtitle: S("subtitle", "Fingers on the screen, one gets picked"),
      difficulty: S("difficulty", "Green run"),
      markerColor: "pink",
    }),
    hostStart,
    renderRules,
    renderHost: (container, room) => mount(container, room, true),
    renderPlayer: (container, room) => mount(container, room, false),
    cleanup: teardown,
    _test: { choose, settingsOf },
  };
})();
