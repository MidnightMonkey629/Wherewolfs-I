/*
 * Higher or Lower - one phone goes round. Guess whether the next card is
 * higher or lower. Right: pass the phone on, the streak grows. Wrong: you
 * drink as many sips as the streak was long (shot / forfeit modes: one).
 * The same value counts as right. Ace is high.
 */

(function () {
  const ID = "higherlower";
  const S = (k, f) => BarKit.S(ID, k, f);
  // Ace high: A counts as 14
  const val = (c) => (c.rank === "A" ? 14 : c.value);

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    s.deck = BarKit.deck();
    s.current = s.deck.pop();
    s.streak = 0;
    s.best = 0;
    s.turn = 0;
    s.last = null; // { guess, card, ok, prev, who, streak }
    paint(s);
  }

  function guess(s, dir) {
    if (s.busy) return;
    if (!s.deck.length) {
      const keep = s.current;
      s.deck = BarKit.deck().filter((c) => c.id !== keep.id);
    }
    const names = BarKit.players(s.settings);
    const who = names.length ? names[s.turn % names.length] : "";
    const prev = s.current;
    const card = s.deck.pop();
    const ok = dir === "higher" ? val(card) >= val(prev) : val(card) <= val(prev);
    s.busy = true;
    s.flip = { prev, card, ok, who, dir };
    paint(s);
    setTimeout(() => {
      s.busy = false;
      s.current = card;
      if (ok) {
        s.streak++;
        s.best = Math.max(s.best, s.streak);
        BarKit.beep(990, 120, "triangle", 0.1);
      } else {
        BarKit.beep(180, 400, "sawtooth", 0.08);
        BarKit.buzz([80, 60, 160]);
      }
      s.last = { ok, who, streak: s.streak, lostStreak: ok ? 0 : s.streak, card, prev, dir };
      if (!ok) s.streak = 0;
      s.turn++;
      s.flip = null;
      paint(s);
    }, 650);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const names = BarKit.players(s.settings);
    const next = names.length ? names[s.turn % names.length] : "";
    const box = el("div", { class: "bar-play" }, []);

    if (s.last) {
      const l = s.last;
      if (l.ok) {
        box.appendChild(el("div", { class: "bar-verdict ok" }, [BarKit.fmt(S("right", "Right! Streak: {n}"), { n: l.streak })]));
      } else {
        box.appendChild(el("div", { class: "bar-verdict bad" }, [S("wrong", "Wrong!")]));
        box.appendChild(BarKit.penaltyCard(s.settings, l.who, l.lostStreak));
      }
    }

    const cards = el("div", { class: "hl-cards" }, [BarKit.cardFace(s.flip ? s.flip.prev : s.current, true)]);
    if (s.flip) cards.appendChild(el("div", { class: "hl-flip" }, [BarKit.cardFace(s.flip.card, true)]));
    else cards.appendChild(BarKit.cardBack(true));
    box.appendChild(cards);

    box.appendChild(
      el("div", { class: "bar-stats" }, [
        el("span", {}, [BarKit.fmt(S("streak", "Streak: {n}"), { n: s.streak })]),
        el("span", {}, [BarKit.fmt(S("best", "Best: {n}"), { n: s.best })]),
        el("span", {}, [BarKit.fmt(S("left", "{n} cards left"), { n: s.deck.length })]),
      ])
    );
    box.appendChild(el("div", { class: "bar-who" }, [next ? BarKit.fmt(S("yourTurn", "{name}: higher or lower?"), { name: next }) : S("turn", "Higher or lower?")]));
    const dis = s.busy ? { disabled: "" } : {};
    box.appendChild(
      el("div", { class: "hl-buttons" }, [
        el("button", { class: "btn hl-up", onclick: () => guess(s, "higher"), ...dis }, ["▲ " + S("higher", "Higher")]),
        el("button", { class: "btn hl-down", onclick: () => guess(s, "lower"), ...dis }, ["▼ " + S("lower", "Lower")]),
      ])
    );
    box.appendChild(el("p", { class: "center-note" }, [S("hint", "Ace is high. The same value counts as right. Right: pass the phone on. Wrong: one sip for every card in the streak.")]));
    w.appendChild(box);
    w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Higher or Lower"), subtitle: S("subtitle", "Guess the next card, keep the streak alive"), difficulty: S("difficulty", "Blue run"), markerColor: "updown" }),
    hostStart,
    renderRules: (c, settings, rerender) => {
      c.innerHTML = "";
      BarKit.setupRules(c, settings, rerender, { min: 1 });
    },
    renderHost: (container, room) => BarKit.stage(ID, container, room, init),
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Higher or Lower")),
    cleanup: () => BarKit.dropStage(ID),
    _test: { val },
  };
})();
