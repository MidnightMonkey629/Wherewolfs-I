/*
 * Kings Cup: Ski Edition - one phone, one deck. Take turns drawing a card;
 * every card has a rule. The rules can be changed on the rules screen.
 * Runs only on the host's phone (see bar-kit.js).
 *
 * settings.kingsRules = { "<rank>": { title, text } }   overrides
 * In a rule text, {who} is replaced by what losing means: "drinks",
 * "takes a shot" or "does a forfeit".
 */

(function () {
  const ID = "kings";
  const S = (k, f) => BarKit.S(ID, k, f);
  const DEFAULTS = {
    A: { title: "Avalanche", text: "Everyone slams a hand on the table. The last one {who}." },
    2: { title: "You", text: "Point at someone: they {who}." },
    3: { title: "Me", text: "You {who}." },
    4: { title: "Off-piste", text: "Everyone touches the floor. The last one {who}." },
    5: { title: "Ski or board", text: "Choose: all skiers or all snowboarders {who}." },
    6: { title: "Rookies", text: "Everyone in their first season {who}. Nobody? Then you do." },
    7: { title: "Summit", text: "Everyone raises a hand. The last one {who}." },
    8: { title: "Chairlift buddy", text: "Pick a buddy: every time you lose until the next 8, your buddy loses too." },
    9: { title: "Rhyme", text: "Say a word. Going round, everyone says a word that rhymes. The first one who can't {who}." },
    10: { title: "Categories", text: "Pick a category (ski brands, resorts, après songs…). Going round, everyone names one. The first one who can't {who}." },
    J: { title: "Never have I ever", text: "Say something you have never done. Everyone who HAS done it {who}." },
    Q: { title: "Question master", text: "Until the next Queen: anyone who answers a question from you {who}." },
    K: { title: "King's rule", text: "Make up a rule for the rest of the game. Anyone who breaks it {who}." },
  };
  const LAST_KING = { title: "The last King!", text: "That was the 4th King: you finish the King's Cup. No cup? Then you {who} twice." };
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

  function ruleFor(settings, rank) {
    const o = (settings.kingsRules || {})[rank] || {};
    const d = DEFAULTS[rank];
    return { title: (o.title || "").trim() || d.title, text: (o.text || "").trim() || d.text };
  }
  const fill = (settings, text) => text.replace(/\{who\}/g, BarKit.penaltyVerb(settings));

  function hostStart(code) {
    Store.patchRoom(code, { gameType: ID, phase: "playing", round: { startedAt: Date.now() } });
  }

  function init(s) {
    s.deck = BarKit.deck();
    s.drawn = [];
    s.kings = 0;
    s.turn = 0;
    s.paint = () => paint(s);
    paint(s);
  }

  function draw(s) {
    if (!s.deck.length) return;
    const c = s.deck.pop();
    s.drawn.push(c);
    if (c.rank === "K") s.kings++;
    s.current = c;
    s.who = BarKit.players(s.settings)[s.turn % Math.max(1, BarKit.players(s.settings).length)] || "";
    s.turn++;
    BarKit.beep(c.rank === "K" ? 660 : 880, 120, "triangle", 0.1);
    BarKit.buzz(30);
    paint(s);
  }

  function paint(s) {
    const w = s.wrap;
    w.innerHTML = "";
    const names = BarKit.players(s.settings);
    const next = names.length ? names[s.turn % names.length] : "";
    const box = el("div", { class: "bar-play" }, []);

    if (s.current) {
      const c = s.current;
      const last = c.rank === "K" && s.kings === 4;
      const rule = last ? LAST_KING : ruleFor(s.settings, c.rank);
      box.appendChild(el("div", { class: "bar-who" }, [s.who ? BarKit.fmt(S("drew", "{name} drew"), { name: s.who }) : ""]));
      box.appendChild(BarKit.cardFace(c, true));
      box.appendChild(
        el("div", { class: "card bar-rule" + (last ? " gold" : "") }, [
          el("h2", {}, [rule.title]),
          el("p", {}, [fill(s.settings, rule.text)]),
          BarKit.penaltyMode(s.settings) === "forfeit" ? el("p", { class: "bar-penalty-idea" }, [S("forfeitIdea", "Forfeit idea: ") + BarKit.forfeit()]) : null,
        ])
      );
    } else {
      box.appendChild(BarKit.cardBack(true));
      box.appendChild(el("p", { class: "center-note" }, [S("intro", "Put a cup in the middle of the table. Whoever draws the 4th King finishes it.")]));
    }

    box.appendChild(
      el("div", { class: "bar-stats" }, [
        el("span", {}, [BarKit.fmt(S("left", "{n} cards left"), { n: s.deck.length })]),
        el("span", {}, ["♚ " + s.kings + "/4"]),
      ])
    );

    if (s.deck.length) {
      box.appendChild(
        el("button", { class: "btn full bar-main", onclick: () => draw(s) }, [next ? BarKit.fmt(S("drawFor", "{name}, draw a card"), { name: next }) : S("draw", "Draw a card")])
      );
    } else {
      box.appendChild(el("p", { class: "center-note" }, [S("empty", "The deck is empty. Good game!")]));
      box.appendChild(
        el("button", {
          class: "btn full bar-main",
          onclick: () => {
            init(s);
          },
        }, [S("again", "New deck")])
      );
    }
    w.appendChild(box);
    w.appendChild(BarKit.bottomBar(s.code, ID));
  }

  function renderHost(container, room) {
    BarKit.stage(ID, container, room, init);
  }

  // ---------- rules screen ----------
  let editOpen = false;
  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    BarKit.setupRules(container, settings, rerender, { min: 2 });
    const card = el("div", { class: "card stack" }, [
      el("button", {
        class: "btn secondary full",
        onclick: () => {
          editOpen = !editOpen;
          rerender();
        },
      }, [editOpen ? S("hideRules", "Hide the card rules") : S("editRules", "Change the card rules")]),
    ]);
    if (editOpen) {
      card.appendChild(el("p", { class: "center-note" }, [S("whoHint", "Write {who} where the loser drinks, takes a shot or does a forfeit: the game fills in what you chose above.")]));
      settings.kingsRules = settings.kingsRules || {};
      RANKS.forEach((rank) => {
        const r = ruleFor(settings, rank);
        const title = el("input", { type: "text", maxlength: "30", value: r.title, "aria-label": rank + " title" }, []);
        const text = el("textarea", { rows: "2", maxlength: "200", "aria-label": rank + " rule" }, []);
        text.value = r.text;
        const save = () => {
          settings.kingsRules[rank] = { title: title.value, text: text.value };
        };
        title.addEventListener("input", save);
        text.addEventListener("input", save);
        card.appendChild(el("div", { class: "kings-edit" }, [el("div", { class: "kings-rank" }, [rank]), el("div", { class: "stack" }, [title, text])]));
      });
      card.appendChild(
        el("button", {
          class: "btn ghost",
          onclick: () => {
            settings.kingsRules = {};
            rerender();
          },
        }, [S("reset", "Back to the standard rules")])
      );
    }
    container.appendChild(card);
  }

  Games[ID] = {
    id: ID,
    oneScreen: true,
    meta: () => ({ title: S("title", "Kings Cup"), subtitle: S("subtitle", "Draw a card, follow the rule"), difficulty: S("difficulty", "Red run"), markerColor: "crown" }),
    hostStart,
    renderRules,
    renderHost,
    renderPlayer: (c, room) => BarKit.renderElsewhere(c, room, S("title", "Kings Cup")),
    cleanup: () => BarKit.dropStage(ID),
    _test: { ruleFor, DEFAULTS },
  };
})();
