/*
 * Tug of War - two players, one phone flat on the table between them.
 * Tap your half as fast as you can: every tap pulls the knot towards you.
 * Pull it over your line and you win.
 */

(function () {
  const ID = "tugofwar";
  const S = (k, f) => BarKit.S(ID, k, f);
  const PULL = 0.035; // share of the way per tap

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    const n = BarKit.players(s.settings);
    s.pair = [n[0] || S("p1", "Player 1"), n[1] || S("p2", "Player 2")];
    s.wins = {};
    s.phase = "ready"; // ready | countdown | pull | done | pick
    s.timers = [];
    s.dispose = () => {
      s.timers.forEach(clearTimeout);
      window.__pisteNightSuspendRender = false;
    };
    paint(s);
  }

  function start(s) {
    BarKit.audio();
    s.pos = 0; // -1 = player 0 (top) wins, +1 = player 1 (bottom) wins
    s.taps = [0, 0];
    s.phase = "countdown";
    s.count = 3;
    window.__pisteNightSuspendRender = true;
    paint(s);
    const step = () => {
      s.count--;
      if (s.count > 0) {
        BarKit.beep(600, 120, "sine", 0.1);
        paint(s);
        s.timers.push(setTimeout(step, 800));
      } else {
        s.phase = "pull";
        BarKit.beep(1000, 220, "square", 0.12);
        paint(s);
      }
    };
    BarKit.beep(600, 120, "sine", 0.1);
    s.timers.push(setTimeout(step, 800));
  }

  function tap(s, side) {
    if (s.phase !== "pull") return;
    s.taps[side]++;
    s.pos += side === 1 ? PULL : -PULL;
    if (s.knot) s.knot.style.top = 50 + s.pos * 50 + "%";
    if (Math.abs(s.pos) >= 1) {
      const winner = s.pos > 0 ? 1 : 0;
      s.phase = "done";
      s.result = { winner, loser: 1 - winner };
      s.wins[s.pair[winner]] = (s.wins[s.pair[winner]] || 0) + 1;
      window.__pisteNightSuspendRender = false;
      BarKit.buzz([60, 40, 160]);
      BarKit.beep(880, 400, "triangle", 0.1);
      paint(s);
    } else if (s.taps[side] % 4 === 0) BarKit.beep(side ? 520 : 440, 30, "square", 0.04);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    if (s.phase === "pick") {
      const list = BarKit.players(s.settings);
      const box = el("div", { class: "bar-play" }, [el("h2", {}, [S("pickTitle", "Who pulls?")])]);
      const row = el("div", { class: "wheel-quick" }, []);
      list.forEach((n) => {
        const on = (s.picked || []).includes(n);
        row.appendChild(
          el("button", {
            class: "btn" + (on ? "" : " secondary"),
            onclick: () => {
              s.picked = on ? s.picked.filter((x) => x !== n) : (s.picked || []).concat(n).slice(-2);
              if (s.picked.length === 2) {
                s.pair = s.picked.slice();
                s.phase = "ready";
              }
              paint(s);
            },
          }, [n])
        );
      });
      box.appendChild(row);
      w.appendChild(box);
      w.appendChild(BarKit.bottomBar(s.code, ID));
      return;
    }

    const halves = BarKit.duelHalves(s.pair.map((n) => n + (s.wins[n] ? "  ·  " + s.wins[n] : "")), (side) => tap(s, side));
    halves.forEach((h, side) => {
      const lab = h.querySelector(".qd-label");
      if (s.phase === "ready") lab.textContent = S("ready", "Ready?");
      if (s.phase === "countdown") lab.textContent = String(s.count);
      if (s.phase === "pull") {
        lab.textContent = S("tap", "TAP TAP TAP!");
        h.classList.add("tw-live");
      }
      if (s.phase === "done") {
        const won = s.result.winner === side;
        lab.textContent = won ? S("win", "You win!") : S("lose", "Pulled over!");
        h.classList.add(won ? "won" : "lost");
      }
    });
    s.knot = el("div", { class: "tw-knot" }, ["🪢"]);
    s.knot.style.top = 50 + (s.pos || 0) * 50 + "%";
    const rope = el("div", { class: "tw-rope", "aria-hidden": "true" }, [el("div", { class: "tw-line top" }, []), el("div", { class: "tw-line bottom" }, []), s.knot]);
    w.appendChild(el("div", { class: "qd-arena tw-arena" }, [halves[0], rope, halves[1]]));

    if (s.phase === "ready" || s.phase === "done") {
      const box = el("div", { class: "bar-play" }, []);
      if (s.phase === "done") box.appendChild(BarKit.penaltyCard(s.settings, s.pair[s.result.loser], 1));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => start(s) }, [s.phase === "done" ? S("rematch", "Rematch") : S("start", "Start")]));
      box.appendChild(el("button", { class: "btn secondary full", onclick: () => ((s.phase = "pick"), (s.picked = []), paint(s)) }, [S("change", "Other players")]));
      box.appendChild(el("p", { class: "center-note" }, [S("hint", "Phone flat between you. Tap your own half as fast as you can: use as many fingers as you like!")]));
      w.appendChild(box);
      w.appendChild(BarKit.bottomBar(s.code, ID));
    }
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Tug of War"), subtitle: S("subtitle", "Tap like mad, pull the rope your way"), difficulty: S("difficulty", "Green run"), markerColor: "rope" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 2 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Tug of War")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
