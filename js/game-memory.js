/*
 * Avalanche Memory - "Simon says" with the four piste colours. The phone
 * plays a sequence; the player whose turn it is taps it back. Right: one
 * more colour is added and the phone goes to the next player. Wrong: you
 * lose and you're out; the next player gets the same sequence. The last
 * one standing wins.
 */

(function () {
  const ID = "memory";
  const S = (k, f) => BarKit.S(ID, k, f);
  const PADS = [
    { id: 0, key: "green", label: "Green", freq: 392 },
    { id: 1, key: "blue", label: "Blue", freq: 523.25 },
    { id: 2, key: "red", label: "Red", freq: 659.25 },
    { id: 3, key: "black", label: "Black", freq: 783.99 },
  ];

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    const names = BarKit.players(s.settings);
    s.alive = names.length ? names.slice() : [S("you", "You")];
    s.out = [];
    s.turn = 0;
    s.seq = [BarKit.randInt(4)];
    s.pos = 0;
    s.phase = "intro"; // intro | show | input | lost | won
    s.timers = [];
    s.dispose = () => {
      s.timers.forEach(clearTimeout);
      window.__pisteNightSuspendRender = false;
    };
    paint(s);
  }

  const who = (s) => s.alive[s.turn % s.alive.length];

  function flash(s, i, ms) {
    const pad = s.padEls && s.padEls[i];
    if (pad) {
      pad.classList.add("lit");
      s.timers.push(setTimeout(() => pad.classList.remove("lit"), ms));
    }
    BarKit.beep(PADS[i].freq, ms, "sine", 0.14);
  }

  function show(s) {
    BarKit.audio();
    s.phase = "show";
    s.pos = 0;
    window.__pisteNightSuspendRender = true;
    paint(s);
    const step = Math.max(260, 650 - s.seq.length * 25);
    s.seq.forEach((p, k) => s.timers.push(setTimeout(() => flash(s, p, step * 0.7), 500 + k * step)));
    s.timers.push(
      setTimeout(() => {
        s.phase = "input";
        paint(s);
      }, 500 + s.seq.length * step)
    );
  }

  function press(s, i) {
    if (s.phase !== "input") return;
    flash(s, i, 180);
    if (i !== s.seq[s.pos]) {
      window.__pisteNightSuspendRender = false;
      const loser = who(s);
      s.lost = loser;
      s.out.push(loser);
      s.alive = s.alive.filter((n, k) => k !== s.turn % s.alive.length);
      if (s.alive.length) s.turn = s.turn % s.alive.length;
      s.phase = "lost";
      BarKit.buzz([100, 60, 200]);
      BarKit.beep(150, 500, "sawtooth", 0.08);
      paint(s);
      return;
    }
    s.pos++;
    if (s.status) s.status.textContent = s.pos + " / " + s.seq.length;
    if (s.pos >= s.seq.length) {
      window.__pisteNightSuspendRender = false;
      s.seq.push(BarKit.randInt(4));
      s.turn = (s.turn + 1) % s.alive.length;
      s.phase = "passed";
      s.timers.push(setTimeout(() => paint(s), 350));
    }
  }

  function pads(s) {
    s.padEls = PADS.map((p) => {
      const b = el("button", { class: "mem-pad mem-" + p.key, "aria-label": S("pad." + p.key, p.label) }, []);
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        press(s, p.id);
      });
      if (s.phase !== "input") b.setAttribute("tabindex", "-1");
      return b;
    });
    return el("div", { class: "mem-grid" + (s.phase === "input" ? " active" : "") }, s.padEls);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const box = el("div", { class: "bar-play" }, []);
    const solo = s.alive.length + s.out.length === 1;
    box.appendChild(
      el("div", { class: "bar-stats" }, [
        el("span", {}, [BarKit.fmt(S("length", "Sequence: {n}"), { n: s.seq.length })]),
        el("span", {}, [BarKit.fmt(S("left", "{n} still in"), { n: s.alive.length })]),
      ])
    );

    const gameOver = s.alive.length === 0 || (!solo && s.alive.length === 1 && s.phase === "lost");
    if (s.phase === "lost") {
      box.appendChild(el("div", { class: "bar-verdict bad" }, [BarKit.fmt(S("wrongBy", "Wrong, {name}! You're out."), { name: s.lost })]));
      box.appendChild(BarKit.penaltyCard(s.settings, s.lost, 1));
      if (gameOver) {
        box.appendChild(
          el("div", { class: "bar-verdict ok" }, [
            solo ? BarKit.fmt(S("soloScore", "You remembered {n} colours."), { n: s.seq.length - 1 }) : BarKit.fmt(S("winner", "{name} wins the Avalanche!"), { name: s.alive[0] }),
          ])
        );
        box.appendChild(el("button", { class: "btn full bar-main", onclick: () => init(s) }, [S("again", "Play again")]));
      } else {
        box.appendChild(el("button", { class: "btn full bar-main", onclick: () => show(s) }, [BarKit.fmt(S("passTo", "{name}: watch and repeat"), { name: who(s) })]));
      }
    } else if (s.phase === "intro" || s.phase === "passed") {
      if (s.phase === "passed") box.appendChild(el("div", { class: "bar-verdict ok" }, [S("right", "Right! One colour added.")]));
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("yourTurn", "{name}, your turn"), { name: who(s) })]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => show(s) }, [S("watch", "Show the sequence")]));
    } else {
      box.appendChild(el("div", { class: "bar-who" }, [s.phase === "show" ? S("watching", "Watch closely…") : BarKit.fmt(S("repeat", "{name}, repeat it!"), { name: who(s) })]));
      s.status = el("div", { class: "mem-status" }, [s.phase === "input" ? "0 / " + s.seq.length : ""]);
      box.appendChild(s.status);
    }
    box.appendChild(pads(s));
    if (s.phase === "intro") box.appendChild(el("p", { class: "center-note" }, [S("hint", "Watch the colours light up, then tap them in the same order. Every turn one more colour joins the avalanche.")]));
    w.appendChild(box);
    if (s.phase !== "show" && s.phase !== "input") w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Avalanche Memory"), subtitle: S("subtitle", "Remember the colours, one more every turn"), difficulty: S("difficulty", "Red run"), markerColor: "quad" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 1 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Avalanche Memory")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
