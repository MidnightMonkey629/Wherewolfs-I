/*
 * Forehead (Heads Up style) - hold the phone upright against your
 * forehead, screen facing the group. They describe the word without saying
 * it. Tilt the phone down (nod) when you got it, up to pass. The group can
 * also tap the big buttons. 60 seconds per turn; after everyone has had a
 * go, the lowest score loses.
 */

(function () {
  const ID = "forehead";
  const S = (k, f) => BarKit.S(ID, k, f);
  const TURN_MS = 60000;
  const TILT_ON = 35; // degrees from where you started
  const TILT_OFF = 15;

  let data = null;
  function load() {
    if (data) return Promise.resolve(data);
    return trackLoad(fetch("data/forehead-en.json"))
      .then(jsonOrThrow)
      .then((d) => (data = d));
  }

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  const names = (s) => {
    const n = BarKit.players(s.settings);
    return n.length ? n : [S("you", "You")];
  };

  function init(s) {
    s.cat = null;
    s.bag = [];
    s.idx = 0; // whose turn
    s.scores = {};
    s.phase = "pick"; // pick | ready | countdown | play | turnEnd | summary
    s.timers = [];
    s.dispose = () => stopPlay(s);
    load().then(() => paint(s), () => paint(s));
    paint(s);
  }

  function nextWord(s) {
    if (!s.bag.length) s.bag = BarKit.shuffle(s.cat.words);
    s.word = s.bag.pop();
    paint(s);
  }

  function stopPlay(s) {
    s.timers.forEach(clearTimeout);
    s.timers = [];
    cancelAnimationFrame(s.raf);
    if (s.onTilt) window.removeEventListener("deviceorientation", s.onTilt);
    s.onTilt = null;
    window.__pisteNightSuspendRender = false;
  }

  function begin(s) {
    BarKit.audio();
    BarKit.motionPermission().then((ok) => {
      s.tilt = ok;
      s.phase = "countdown";
      s.count = 3;
      s.got = [];
      s.passed = [];
      window.__pisteNightSuspendRender = true;
      paint(s);
      const step = () => {
        s.count--;
        if (s.count > 0) {
          BarKit.beep(660, 120, "sine", 0.1);
          paint(s);
          s.timers.push(setTimeout(step, 1000));
        } else startPlay(s);
      };
      BarKit.beep(660, 120, "sine", 0.1);
      s.timers.push(setTimeout(step, 1000));
    });
  }

  function startPlay(s) {
    s.phase = "play";
    s.endAt = performance.now() + TURN_MS;
    s.base = null;
    s.armed = true;
    BarKit.beep(990, 200, "triangle", 0.12);
    if (s.tilt) {
      s.onTilt = (e) => {
        if (e.beta == null || s.phase !== "play") return;
        if (s.base == null) s.base = e.beta;
        const d = e.beta - s.base;
        if (s.armed && d > TILT_ON) {
          s.armed = false;
          answer(s, true);
        } else if (s.armed && d < -TILT_ON) {
          s.armed = false;
          answer(s, false);
        } else if (!s.armed && Math.abs(d) < TILT_OFF) s.armed = true;
      };
      window.addEventListener("deviceorientation", s.onTilt);
    }
    nextWord(s);
    const tick = () => {
      const left = s.endAt - performance.now();
      if (s.bar) s.bar.style.width = Math.max(0, (left / TURN_MS) * 100) + "%";
      if (s.clock) s.clock.textContent = Math.max(0, Math.ceil(left / 1000));
      if (left <= 0) return endTurn(s);
      s.raf = requestAnimationFrame(tick);
    };
    s.raf = requestAnimationFrame(tick);
  }

  function answer(s, ok) {
    if (s.phase !== "play") return;
    (ok ? s.got : s.passed).push(s.word);
    BarKit.buzz(ok ? 60 : [30, 40, 30]);
    BarKit.beep(ok ? 1050 : 260, ok ? 160 : 220, ok ? "triangle" : "sawtooth", 0.1);
    if (s.flashEl) {
      s.flashEl.classList.remove("fh-ok", "fh-pass");
      void s.flashEl.offsetWidth;
      s.flashEl.classList.add(ok ? "fh-ok" : "fh-pass");
    }
    nextWord(s);
  }

  function endTurn(s) {
    stopPlay(s);
    const n = names(s)[s.idx];
    s.scores[n] = s.got.length;
    s.phase = "turnEnd";
    BarKit.beep(440, 500, "square", 0.08);
    BarKit.buzz([200, 100, 200]);
    paint(s);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const list = names(s);
    const box = el("div", { class: "bar-play" }, []);

    if (s.phase === "pick") {
      box.appendChild(el("h2", {}, [S("pickCat", "Pick a category")]));
      if (!data) box.appendChild(el("p", { class: "center-note" }, [S("loading", "Loading words…")]));
      else
        data.categories.forEach((c) =>
          box.appendChild(
            el("button", {
              class: "btn full",
              onclick: () => {
                s.cat = c;
                s.bag = BarKit.shuffle(c.words);
                s.phase = "ready";
                paint(s);
              },
            }, [S("cat." + c.id, c.title)])
          )
        );
    } else if (s.phase === "ready") {
      box.appendChild(el("div", { class: "bar-stats" }, [el("span", {}, [S("cat." + s.cat.id, s.cat.title)]), el("span", {}, [BarKit.fmt(S("turnOf", "Turn {i} of {n}"), { i: s.idx + 1, n: list.length })])]));
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("holder", "{name} holds the phone"), { name: list[s.idx] })]));
      box.appendChild(el("p", { class: "center-note" }, [S("how", "Hold the phone upright against your forehead, screen facing the group. Nod down when you guessed it, tilt up to pass. The group can also tap the buttons.")]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => begin(s) }, [S("start", "Start (60 seconds)")]));
      box.appendChild(el("button", { class: "btn ghost", onclick: () => ((s.phase = "pick"), paint(s)) }, [S("otherCat", "Other category")]));
    } else if (s.phase === "countdown") {
      box.appendChild(el("div", { class: "fh-count" }, [String(s.count)]));
      box.appendChild(el("p", { class: "center-note" }, [S("toForehead", "Phone to your forehead!")]));
    } else if (s.phase === "play") {
      s.flashEl = el("div", { class: "fh-screen" }, []);
      s.bar = el("div", { class: "fh-bar-fill" }, []);
      s.clock = el("div", { class: "fh-clock" }, ["60"]);
      s.flashEl.appendChild(el("div", { class: "fh-bar" }, [s.bar]));
      s.flashEl.appendChild(s.clock);
      s.flashEl.appendChild(el("div", { class: "fh-word" }, [s.word || ""]));
      const okB = el("button", { class: "btn fh-btn fh-btn-ok" }, ["✓ " + S("got", "Got it")]);
      const passB = el("button", { class: "btn fh-btn fh-btn-pass" }, ["✗ " + S("pass", "Pass")]);
      okB.addEventListener("pointerdown", (e) => (e.preventDefault(), answer(s, true)));
      passB.addEventListener("pointerdown", (e) => (e.preventDefault(), answer(s, false)));
      s.flashEl.appendChild(el("div", { class: "fh-btns" }, [passB, okB]));
      w.appendChild(s.flashEl);
      return;
    } else if (s.phase === "turnEnd") {
      const n = list[s.idx];
      box.appendChild(el("div", { class: "bar-verdict ok" }, [BarKit.fmt(S("score", "{name}: {n} right"), { name: n, n: s.got.length })]));
      box.appendChild(
        el("div", { class: "card fh-words" }, [
          el("div", {}, s.got.map((x) => el("span", { class: "fh-tag ok" }, [x]))),
          el("div", {}, s.passed.map((x) => el("span", { class: "fh-tag" }, [x]))),
        ])
      );
      const last = s.idx >= list.length - 1;
      box.appendChild(
        el("button", {
          class: "btn full bar-main",
          onclick: () => {
            if (last) s.phase = "summary";
            else {
              s.idx++;
              s.phase = "ready";
            }
            paint(s);
          },
        }, [last ? S("results", "Show the results") : BarKit.fmt(S("passTo", "Pass the phone to {name}"), { name: list[s.idx + 1] })])
      );
    } else if (s.phase === "summary") {
      const sorted = list.map((n) => ({ n, sc: s.scores[n] || 0 })).sort((a, b) => b.sc - a.sc);
      box.appendChild(el("h2", {}, [S("resultsTitle", "Results")]));
      box.appendChild(el("ol", { class: "pt-list" }, sorted.map((r) => el("li", {}, [el("strong", {}, [r.n]), " " + r.sc]))));
      if (sorted.length > 1) {
        const low = sorted[sorted.length - 1].sc;
        sorted.filter((r) => r.sc === low).forEach((r) => box.appendChild(BarKit.penaltyCard(s.settings, r.n, 1)));
      }
      box.appendChild(
        el("button", {
          class: "btn full bar-main",
          onclick: () => {
            s.idx = 0;
            s.scores = {};
            s.phase = "pick";
            paint(s);
          },
        }, [S("again", "Play again")])
      );
    }
    w.appendChild(box);
    w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Forehead"), subtitle: S("subtitle", "Phone on your head, the group explains"), difficulty: S("difficulty", "Blue run"), markerColor: "forehead" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 2 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Forehead")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
