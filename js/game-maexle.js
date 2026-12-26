/*
 * Mäxle (Mia) - the dice bluffing game, one phone passed round.
 *
 * Roll two dice under the cup (only you peek), then claim a throw that
 * beats the one before - true or a bluff - and pass the phone on. The next
 * player either believes you (and rolls to beat it) or lifts the cup.
 * Caught bluffing, or wrongly calling someone a liar: you lose.
 *
 * Ranking, low to high: 31 32 41 42 43 51 … 65, then the pairs 11 22 … 66,
 * then Mäxle (21), the best throw. A claimed Mäxle must be checked: if it
 * is real, the one who lifted loses double.
 */

(function () {
  const ID = "maexle";
  const S = (k, f) => BarKit.S(ID, k, f);

  // every throw from lowest to highest
  const ORDER = (() => {
    const normal = [];
    for (let hi = 3; hi <= 6; hi++) for (let lo = 1; lo < hi; lo++) if (!(hi === 2 && lo === 1)) normal.push(hi * 10 + lo);
    const pairs = [11, 22, 33, 44, 55, 66];
    return normal.filter((v) => v !== 21).concat(pairs, [21]);
  })();
  const rank = (v) => ORDER.indexOf(v);
  const throwValue = (a, b) => Math.max(a, b) * 10 + Math.min(a, b);
  const label = (v) => (v === 21 ? S("maexle", "Mäxle!") : v % 11 === 0 ? BarKit.fmt(S("pair", "Pair of {n}s"), { n: v / 11 }) : String(v));

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    s.turn = 0;
    s.claim = null; // { value, by, actual }
    s.phase = "start"; // start | rolled | passing | decide | reveal
    s.dice = null;
    s.peek = false;
    paint(s);
  }

  const names = (s) => {
    const n = BarKit.players(s.settings);
    return n.length ? n : [S("p1", "Player 1"), S("p2", "Player 2")];
  };
  const who = (s, off) => {
    const n = names(s);
    return n[(s.turn + (off || 0)) % n.length];
  };

  function roll(s) {
    s.dice = [1 + BarKit.randInt(6), 1 + BarKit.randInt(6)];
    s.phase = "rolled";
    s.peek = false;
    BarKit.beep(300, 80, "square", 0.06);
    setTimeout(() => BarKit.beep(380, 80, "square", 0.06), 90);
    BarKit.buzz(40);
    paint(s);
  }

  function claim(s, value) {
    s.claim = { value, by: who(s), actual: throwValue(s.dice[0], s.dice[1]) };
    s.turn++;
    s.dice = null;
    s.phase = "passing";
    paint(s);
  }

  function lift(s) {
    const c = s.claim;
    const truth = rank(c.actual) >= rank(c.value);
    const lifter = who(s);
    s.reveal = {
      claim: c,
      truth,
      loser: truth ? lifter : c.by,
      double: truth && c.value === 21,
    };
    s.phase = "reveal";
    BarKit.buzz([80, 60, 160]);
    BarKit.beep(truth ? 220 : 880, 350, truth ? "sawtooth" : "triangle", 0.09);
    paint(s);
  }

  function newRound(s) {
    // the loser starts the next round
    const n = names(s);
    const i = n.indexOf(s.reveal.loser);
    s.turn = i >= 0 ? i : s.turn;
    s.claim = null;
    s.reveal = null;
    s.phase = "start";
    paint(s);
  }

  function diceView(s) {
    const faces = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
    if (!s.dice || !s.peek) return el("div", { class: "mx-cup" }, [el("span", {}, ["🎲"]), el("small", {}, [S("cup", "Under the cup")])]);
    return el("div", { class: "mx-cup open" }, [
      el("div", { class: "mx-dice" }, [faces[s.dice[0]] + " " + faces[s.dice[1]]]),
      el("small", {}, [label(throwValue(s.dice[0], s.dice[1]))]),
    ]);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const box = el("div", { class: "bar-play" }, []);
    const c = s.claim;

    if (s.phase === "reveal") {
      const r = s.reveal;
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("claimed", "{name} claimed {claim}"), { name: r.claim.by, claim: label(r.claim.value) })]));
      const a = r.claim.actual;
      const faces = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
      box.appendChild(
        el("div", { class: "mx-cup open" }, [el("div", { class: "mx-dice" }, [faces[Math.floor(a / 10)] + " " + faces[a % 10]]), el("small", {}, [S("real", "Real throw: ") + label(a)])])
      );
      box.appendChild(el("div", { class: "bar-verdict " + (r.truth ? "ok" : "bad") }, [r.truth ? S("truth", "It was true!") : S("bluff", "Bluff!")]));
      box.appendChild(BarKit.penaltyCard(s.settings, r.loser, r.double ? 2 : 1));
      if (r.double && BarKit.penaltyMode(s.settings) !== "sip") box.appendChild(el("p", { class: "center-note" }, [S("double", "A real Mäxle: double penalty!")]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => newRound(s) }, [BarKit.fmt(S("next", "New round: {name} starts"), { name: r.loser })]));
    } else if (s.phase === "passing") {
      box.appendChild(el("div", { class: "mx-claim" }, [el("small", {}, [BarKit.fmt(S("claims", "{name} claims"), { name: c.by })]), el("strong", {}, [label(c.value)])]));
      box.appendChild(el("button", { class: "btn full bar-main", onclick: () => ((s.phase = "decide"), paint(s)) }, [BarKit.fmt(S("passTo", "Pass the phone to {name}"), { name: who(s) })]));
      box.appendChild(el("p", { class: "center-note" }, [BarKit.fmt(S("passHint", "{name}: tap when you've got the phone."), { name: who(s) })]));
    } else if (s.phase === "decide") {
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("yourMove", "{name}, your move"), { name: who(s) })]));
      box.appendChild(el("div", { class: "mx-claim" }, [el("small", {}, [BarKit.fmt(S("claims", "{name} claims"), { name: c.by })]), el("strong", {}, [label(c.value)])]));
      box.appendChild(el("button", { class: "btn full bar-main mx-lift", onclick: () => lift(s) }, [S("lift", "Lift the cup!")]));
      if (c.value !== 21)
        box.appendChild(el("button", { class: "btn secondary full", onclick: () => roll(s) }, [S("believe", "I believe it: roll to beat it")]));
      else box.appendChild(el("p", { class: "center-note" }, [S("mustLift", "A Mäxle can't be beaten: you have to lift the cup.")]));
    } else {
      // start or rolled: the player whose turn it is
      box.appendChild(el("div", { class: "bar-who" }, [BarKit.fmt(S("turnOf", "{name}'s turn"), { name: who(s) })]));
      if (c) box.appendChild(el("p", { class: "center-note" }, [BarKit.fmt(S("toBeat", "To beat: {claim}"), { claim: label(c.value) })]));
      box.appendChild(diceView(s));
      if (s.phase === "start") {
        box.appendChild(el("button", { class: "btn full bar-main", onclick: () => roll(s) }, [S("roll", "Roll the dice")]));
        box.appendChild(el("p", { class: "center-note" }, [S("rules", "Low to high: 31, 32, 41 … 65, then pairs 11 to 66, then Mäxle (2+1).")]));
      } else {
        const peek = el("button", { class: "btn secondary full" }, [s.peek ? S("hide", "Hide") : S("peek", "Peek (only you!)")]);
        peek.addEventListener("click", () => {
          s.peek = !s.peek;
          paint(s);
        });
        box.appendChild(peek);
        const min = c ? rank(c.value) + 1 : 0;
        const actual = throwValue(s.dice[0], s.dice[1]);
        if (s.peek && rank(actual) >= min)
          box.appendChild(el("button", { class: "btn full bar-main", onclick: () => claim(s, actual) }, [BarKit.fmt(S("truthful", "Claim what I threw ({v})"), { v: label(actual) })]));
        box.appendChild(el("div", { class: "field-label", style: "margin-top:0.4rem;" }, [S("orClaim", "Or claim (bluff):")]));
        const grid = el("div", { class: "mx-grid" }, []);
        ORDER.slice(min).forEach((v) => grid.appendChild(el("button", { class: "btn secondary", onclick: () => claim(s, v) }, [v === 21 ? "21 ★" : String(v)])));
        box.appendChild(grid);
      }
    }
    w.appendChild(box);
    w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Mäxle"), subtitle: S("subtitle", "Roll, claim, bluff: believe it or lift the cup"), difficulty: S("difficulty", "Red run"), markerColor: "dice" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 2 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Mäxle")),
    cleanup: () => BarKit.dropStage(ID),
    _test: { ORDER, rank, throwValue },
  };
})();
