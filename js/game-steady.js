/*
 * Steady Hand - keep the ball inside the circle by holding the phone dead
 * still. The circle shrinks and a growing "wind" pushes the ball around.
 * Everyone has a go; the shortest time loses. Uses the motion sensor
 * (iPhone asks for permission once).
 */

(function () {
  const ID = "steady";
  const S = (k, f) => BarKit.S(ID, k, f);

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  const names = (s) => {
    const n = BarKit.players(s.settings);
    return n.length ? n : [S("you", "You")];
  };

  function init(s) {
    s.idx = 0;
    s.times = {};
    s.phase = "ready"; // ready | countdown | play | out | summary | nosensor
    s.timers = [];
    s.dispose = () => stop(s);
    paint(s);
  }

  function stop(s) {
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
      if (!ok) {
        s.phase = "nosensor";
        paint(s);
        return;
      }
      s.tilt = { b: 0, g: 0, got: false };
      s.base = null;
      s.onTilt = (e) => {
        if (e.beta == null) return;
        if (s.base == null && s.phase === "play") s.base = { b: e.beta, g: e.gamma || 0 };
        s.tilt.b = e.beta;
        s.tilt.g = e.gamma || 0;
        s.tilt.got = true;
      };
      window.addEventListener("deviceorientation", s.onTilt);
      s.phase = "countdown";
      s.count = 3;
      window.__pisteNightSuspendRender = true;
      paint(s);
      const step = () => {
        s.count--;
        if (s.count > 0) {
          BarKit.beep(600, 100, "sine", 0.1);
          paint(s);
          s.timers.push(setTimeout(step, 900));
        } else play(s);
      };
      BarKit.beep(600, 100, "sine", 0.1);
      s.timers.push(setTimeout(step, 900));
    });
  }

  function play(s) {
    s.phase = "play";
    s.base = null;
    paint(s);
    // no sensor events at all after 1.5 s: this device can't play
    s.timers.push(
      setTimeout(() => {
        if (s.phase === "play" && !s.tilt.got) {
          stop(s);
          s.phase = "nosensor";
          paint(s);
        }
      }, 1500)
    );
    const ball = { x: 0, y: 0, vx: 0, vy: 0 };
    const wind = { x: 0, y: 0 };
    const t0 = performance.now();
    let last = t0;
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const el_ = (now - t0) / 1000;
      // circle: from 42% of the arena down to 12% over 40 seconds
      const r = Math.max(0.12, 0.42 - el_ * 0.0075);
      if (s.base) {
        const ax = (s.tilt.g - s.base.g) * 0.06;
        const ay = (s.tilt.b - s.base.b) * 0.06;
        // wind drifts randomly and gets stronger
        const strength = Math.min(0.9, 0.08 + el_ * 0.02);
        wind.x += (Math.random() - 0.5) * strength * dt * 4;
        wind.y += (Math.random() - 0.5) * strength * dt * 4;
        wind.x *= 0.98;
        wind.y *= 0.98;
        ball.vx = (ball.vx + (ax + wind.x) * dt) * 0.985;
        ball.vy = (ball.vy + (ay + wind.y) * dt) * 0.985;
        ball.x += ball.vx * dt;
        ball.y += ball.vy * dt;
      }
      if (s.circleEl) {
        s.circleEl.style.width = s.circleEl.style.height = r * 200 + "%";
        s.ballEl.style.left = 50 + ball.x * 100 + "%";
        s.ballEl.style.top = 50 + ball.y * 100 + "%";
        s.timeEl.textContent = el_.toFixed(1) + " s";
      }
      if (Math.hypot(ball.x, ball.y) > r) return out(s, el_);
      s.raf = requestAnimationFrame(frame);
    };
    s.raf = requestAnimationFrame(frame);
  }

  function out(s, secs) {
    stop(s);
    const n = names(s)[s.idx];
    s.times[n] = secs;
    s.last = secs;
    s.phase = "out";
    BarKit.buzz([150, 80, 150]);
    BarKit.beep(180, 450, "sawtooth", 0.08);
    paint(s);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const list = names(s);
    const box = el("div", { class: "bar-play" }, []);
    const n = list[s.idx];

    if (s.phase === "countdown" || s.phase === "play") {
      s.circleEl = el("div", { class: "st-circle" }, []);
      s.ballEl = el("div", { class: "st-ball" }, []);
      s.timeEl = el("div", { class: "st-time" }, ["0.0 s"]);
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("holding", "{name}, hold still!"), { name: n })]));
      box.appendChild(el("div", { class: "st-arena" }, [s.circleEl, s.ballEl, s.phase === "countdown" ? el("div", { class: "st-count" }, [String(s.count)]) : null]));
      box.appendChild(s.timeEl);
      w.appendChild(box);
      return;
    }

    if (s.phase === "nosensor") {
      box.appendChild(el("div", { class: "bar-verdict bad" }, [S("noSensor", "No motion sensor")]));
      box.appendChild(el("p", { class: "center-note" }, [S("noSensorText", "This phone doesn't give the game its movement (or permission was refused). On an iPhone: close the app completely, open it again and tap Allow when asked.")]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => ((s.phase = "ready"), paint(s)) }, [S("retry", "Try again")]));
    } else if (s.phase === "ready") {
      box.appendChild(el("div", { class: "bar-stats" }, [el("span", {}, [BarKit.fmt(S("turnOf", "Turn {i} of {n}"), { i: s.idx + 1, n: list.length })])]));
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("yourTurn", "{name}, your turn"), { name: n })]));
      box.appendChild(el("p", { class: "center-note" }, [S("how", "Hold the phone flat in one hand. Keep the ball inside the circle: the circle shrinks and the wind gets stronger.")]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => begin(s) }, [S("start", "Start")]));
    } else if (s.phase === "out") {
      box.appendChild(el("div", { class: "bar-verdict" }, [BarKit.fmt(S("lasted", "{name} lasted {t} seconds"), { name: n, t: s.last.toFixed(1) })]));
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
      const sorted = list.map((x) => ({ n: x, t: s.times[x] || 0 })).sort((a, b) => b.t - a.t);
      box.appendChild(el("h2", {}, [S("resultsTitle", "Results")]));
      box.appendChild(el("ol", { class: "pt-list" }, sorted.map((r) => el("li", {}, [el("strong", {}, [r.n]), " " + r.t.toFixed(1) + " s"]))));
      if (sorted.length > 1) box.appendChild(BarKit.penaltyCard(s.settings, sorted[sorted.length - 1].n, 1));
      box.appendChild(
        el("button", {
          class: "btn full bar-main",
          onclick: () => {
            s.idx = 0;
            s.times = {};
            s.phase = "ready";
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
    meta: () => ({ title: S("title", "Steady Hand"), subtitle: S("subtitle", "Keep the ball in the circle"), difficulty: S("difficulty", "Red run"), markerColor: "target" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 1 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Steady Hand")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
