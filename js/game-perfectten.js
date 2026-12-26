/*
 * Perfect Ten - stop the clock at exactly 10.00 seconds. The numbers
 * disappear after 3 seconds, so you have to feel it. Everyone has a go;
 * whoever is furthest off loses. Spot on (within 0.05 s)? Then you pick
 * someone who loses as well.
 */

(function () {
  const ID = "perfectten";
  const S = (k, f) => BarKit.S(ID, k, f);
  const TARGET = 10000;
  const VISIBLE = 3000;
  const PERFECT = 50; // ms

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    s.round = 1;
    s.results = []; // { name, ms }
    s.idx = 0;
    s.phase = "turn"; // turn | running | stopped | summary
    s.raf = 0;
    s.dispose = () => {
      cancelAnimationFrame(s.raf);
      window.__pisteNightSuspendRender = false;
    };
    paint(s);
  }

  const secs = (ms) => (ms / 1000).toFixed(2);
  const off = (ms) => Math.abs(ms - TARGET);

  function startClock(s) {
    BarKit.audio();
    s.phase = "running";
    s.t0 = performance.now();
    window.__pisteNightSuspendRender = true;
    paint(s);
    const tick = () => {
      const now = performance.now() - s.t0;
      if (s.clock) s.clock.textContent = now < VISIBLE ? secs(now) : "?.??";
      if (s.phase === "running") s.raf = requestAnimationFrame(tick);
    };
    s.raf = requestAnimationFrame(tick);
  }

  function stopClock(s) {
    if (s.phase !== "running") return;
    const ms = Math.round(performance.now() - s.t0);
    cancelAnimationFrame(s.raf);
    window.__pisteNightSuspendRender = false;
    const names = BarKit.players(s.settings);
    s.results.push({ name: names[s.idx] || S("you", "You"), ms });
    s.phase = "stopped";
    s.lastMs = ms;
    if (off(ms) <= PERFECT) {
      BarKit.beep(1320, 500, "triangle", 0.12);
      BarKit.buzz([50, 50, 50, 50, 200]);
    } else BarKit.beep(520, 160, "sine", 0.1);
    paint(s);
  }

  function nextPlayer(s) {
    const names = BarKit.players(s.settings);
    s.idx++;
    s.phase = s.idx >= Math.max(1, names.length) ? "summary" : "turn";
    paint(s);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const names = BarKit.players(s.settings);
    const box = el("div", { class: "bar-play" }, []);
    box.appendChild(el("div", { class: "bar-stats" }, [el("span", {}, [BarKit.fmt(S("roundN", "Round {n}"), { n: s.round })]), el("span", {}, [S("target", "Target: 10.00 s")])]));

    if (s.phase === "summary") {
      const sorted = s.results.slice().sort((a, b) => off(a.ms) - off(b.ms));
      const worst = sorted[sorted.length - 1];
      const perfect = sorted.filter((r) => off(r.ms) <= PERFECT);
      box.appendChild(el("h2", {}, [S("results", "Results")]));
      box.appendChild(
        el("ol", { class: "pt-list" }, sorted.map((r) => el("li", { class: off(r.ms) <= PERFECT ? "perfect" : r === worst ? "worst" : "" }, [el("strong", {}, [r.name]), " " + secs(r.ms) + " s  (" + (r.ms >= TARGET ? "+" : "−") + secs(off(r.ms)) + ")"])))
      );
      if (sorted.length > 1) box.appendChild(BarKit.penaltyCard(s.settings, worst.name, 1));
      perfect.forEach((p) => box.appendChild(el("p", { class: "bar-verdict ok" }, [BarKit.fmt(S("perfectPick", "{name} was spot on and picks someone who loses too!"), { name: p.name })])));
      box.appendChild(
        el("button", {
          class: "btn full bar-main",
          onclick: () => {
            s.round++;
            s.results = [];
            s.idx = 0;
            s.phase = "turn";
            paint(s);
          },
        }, [S("again", "Next round")])
      );
      w.appendChild(box);
      w.appendChild(BarKit.bottomBar(s.code, ID));
      return;
    }

    const name = names[s.idx] || S("you", "You");
    box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("turn", "{name}'s turn"), { name })]));
    s.clock = el("div", { class: "pt-clock" + (s.phase === "stopped" && off(s.lastMs) <= PERFECT ? " perfect" : "") }, [s.phase === "stopped" ? secs(s.lastMs) : "0.00"]);
    box.appendChild(s.clock);

    if (s.phase === "turn") {
      box.appendChild(el("button", { class: "btn full bar-main pt-big", onclick: () => startClock(s) }, [S("start", "Start")]));
      box.appendChild(el("p", { class: "center-note" }, [S("hint", "Tap Start, count in your head and tap Stop at exactly 10.00 seconds. The numbers disappear after 3 seconds.")]));
    } else if (s.phase === "running") {
      const stop = el("button", { class: "btn full bar-main pt-big pt-stop" }, [S("stop", "Stop")]);
      stop.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        stopClock(s);
      });
      box.appendChild(stop);
    } else if (s.phase === "stopped") {
      const d = off(s.lastMs);
      box.appendChild(
        el("p", { class: "bar-verdict" + (d <= PERFECT ? " ok" : "") }, [
          d <= PERFECT ? S("perfect", "PERFECT!") : BarKit.fmt(S("offBy", "{s} seconds off"), { s: secs(d) }),
        ])
      );
      const last = s.idx >= names.length - 1;
      box.appendChild(
        el("button", { class: "btn full bar-main", onclick: () => nextPlayer(s) }, [
          last ? S("showResults", "Show the results") : BarKit.fmt(S("passTo", "Pass the phone to {name}"), { name: names[s.idx + 1] }),
        ])
      );
    }
    w.appendChild(box);
    if (s.phase !== "running") w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Perfect Ten"), subtitle: S("subtitle", "Stop the clock at exactly 10 seconds"), difficulty: S("difficulty", "Blue run"), markerColor: "stopwatch" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 2 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Perfect Ten")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
