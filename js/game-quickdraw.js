/*
 * Quick Draw - a reaction duel on one phone. Lay it flat between two
 * players; each gets one half of the screen (the top half is upside down
 * for the player across the table). The screen turns green after a random
 * wait: the first one to tap their half wins. Tap while it is still red
 * and you lose on the spot.
 */

(function () {
  const ID = "quickdraw";
  const S = (k, f) => BarKit.S(ID, k, f);

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    const names = BarKit.players(s.settings);
    s.pair = [names[0] || S("p1", "Player 1"), names[1] || S("p2", "Player 2")];
    s.wins = {};
    s.phase = "ready"; // ready | wait | go | done | pick
    s.timer = null;
    s.dispose = () => {
      clearTimeout(s.timer);
      window.__pisteNightSuspendRender = false;
    };
    paint(s);
  }

  function start(s) {
    BarKit.audio();
    s.phase = "wait";
    s.result = null;
    window.__pisteNightSuspendRender = true; // no redraws under the thumbs
    paint(s);
    // 1.5 to 5 seconds, drawn fairly
    const wait = 1500 + BarKit.randInt(3500);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.phase = "go";
      s.goAt = performance.now();
      BarKit.beep(1200, 150, "square", 0.12);
      paint(s);
    }, wait);
  }

  function tap(s, side) {
    if (s.phase === "wait") {
      clearTimeout(s.timer);
      finish(s, 1 - side, side, null);
    } else if (s.phase === "go") {
      finish(s, side, 1 - side, Math.round(performance.now() - s.goAt));
    }
  }

  function finish(s, winner, loser, ms) {
    s.phase = "done";
    window.__pisteNightSuspendRender = false;
    s.result = { winner, loser, ms, falseStart: ms == null };
    const name = s.pair[winner];
    s.wins[name] = (s.wins[name] || 0) + 1;
    BarKit.buzz([60, 40, 140]);
    BarKit.beep(ms == null ? 200 : 880, 300, ms == null ? "sawtooth" : "triangle", 0.1);
    paint(s);
  }

  function half(s, side) {
    const name = s.pair[side];
    let label = "";
    let cls = "qd-half side-" + side;
    if (s.phase === "ready") label = S("ready", "Ready?");
    if (s.phase === "wait") {
      label = S("wait", "Wait for green…");
      cls += " red";
    }
    if (s.phase === "go") {
      label = S("go", "TAP!");
      cls += " green";
    }
    if (s.phase === "done") {
      const r = s.result;
      if (r.winner === side) {
        label = r.falseStart ? S("winFalse", "You win: false start!") : BarKit.fmt(S("winMs", "You win! {ms} ms"), { ms: r.ms });
        cls += " won";
      } else {
        label = r.falseStart ? S("tooSoon", "Too soon!") : S("tooSlow", "Too slow!");
        cls += " lost";
      }
    }
    const node = el("div", { class: cls, role: "button", "aria-label": name }, [
      el("div", { class: "qd-name" }, [name + (s.wins[name] ? "  ·  " + s.wins[name] : "")]),
      el("div", { class: "qd-label" }, [label]),
    ]);
    node.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      tap(s, side);
    });
    return node;
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    if (s.phase === "pick") {
      w.appendChild(pickScreen(s));
      w.appendChild(BarKit.bottomBar(s.code, ID));
      return;
    }
    w.appendChild(el("div", { class: "qd-arena" }, [half(s, 0), half(s, 1)]));
    const box = el("div", { class: "bar-play" }, []);
    if (s.phase === "done") {
      box.appendChild(BarKit.penaltyCard(s.settings, s.pair[s.result.loser], 1));
    }
    if (s.phase === "ready" || s.phase === "done") {
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => start(s) }, [s.phase === "done" ? S("rematch", "Rematch") : S("start", "Start the duel")]));
      box.appendChild(
        el("button", {
          class: "btn secondary full",
          onclick: () => {
            s.phase = "pick";
            s.picked = [];
            paint(s);
          },
        }, [S("change", "Other players")])
      );
      box.appendChild(el("p", { class: "center-note" }, [S("hint", "Put the phone flat between you. Your half is the one closest to you.")]));
    }
    w.appendChild(box);
    if (s.phase === "ready" || s.phase === "done") w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  function pickScreen(s) {
    const names = BarKit.players(s.settings);
    const box = el("div", { class: "bar-play" }, [el("h2", {}, [S("pickTitle", "Who duels?")])]);
    const chips = el("div", { class: "wheel-quick" }, []);
    names.forEach((n) => {
      const on = s.picked.includes(n);
      chips.appendChild(
        el("button", {
          class: "btn" + (on ? "" : " secondary"),
          onclick: () => {
            s.picked = on ? s.picked.filter((x) => x !== n) : s.picked.concat(n).slice(-2);
            if (s.picked.length === 2) {
              s.pair = s.picked.slice();
              s.phase = "ready";
            }
            paint(s);
          },
        }, [n])
      );
    });
    box.appendChild(chips);
    box.appendChild(
      el("button", {
        class: "btn ghost",
        ...(names.length < 2 ? { disabled: "" } : {}),
        onclick: () => {
          const sh = BarKit.shuffle(names);
          s.pair = [sh[0], sh[1]];
          s.phase = "ready";
          paint(s);
        },
      }, [S("random", "Two at random")])
    );
    return box;
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Quick Draw"), subtitle: S("subtitle", "Wait for green, tap first"), difficulty: S("difficulty", "Green run"), markerColor: "bolt" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 2 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Quick Draw")),
    cleanup: () => BarKit.dropStage(ID),
  };
})();
