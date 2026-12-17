/*
 * Never Have I Ever: anonymous aggregate poll by default. Nobody's
 * individual answer is shown, only the group percentage - that's the
 * point, so people answer honestly. The host can turn that off before
 * starting (settings.nhieAnonymous: false) to show who said yes
 * instead, for groups who'd rather call each other out than keep it a
 * secret. Drink-mode is a cosmetic toggle only (changes a line of hint
 * text); the game works identically with it off, as a sober energizer.
 *
 * round = { stmtIndex, phase: "voting" | "reveal" }
 * responses key: "nhie_<i>" -> playerId -> { value: true|false }
 * settings.nhieAnonymous (default true), settings.nhieStatementCount
 * (default null/falsy = play the whole list), settings.nhieGrade
 * ("safe" | "medium" | "spicy", default "safe") picks which statement
 * pool is active - same tiered-pool pattern as game-madlibs.js's
 * NAME_PROMPTS. All set once, before the game starts, on the pre-game
 * rules screen (renderRules below).
 */

(function () {
  let STATEMENTS = { safe: [], medium: [], spicy: [] };
  ["safe", "medium", "spicy"].forEach((grade) => {
    trackLoad(fetch(`data/nhie-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (STATEMENTS[grade] = data)));
  });

  function activeList(settings) {
    return STATEMENTS[settings.nhieGrade || "safe"] || [];
  }

  // Shuffled play order, made once per game in hostStart: the game walks
  // through round.deck, so no item repeats within a game and every new
  // game gets a fresh order.
  function shuffledDeck(n) {
    const a = Array.from({ length: n }, (_, k) => k);
    for (let k = a.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [a[k], a[j]] = [a[j], a[k]];
    }
    return a;
  }
  function itemAt(room, i) {
    const list = activeList(room.settings);
    const deck = room.round && room.round.deck;
    return list[deck && deck.length === list.length ? deck[i] : i];
  }

  function roundKey(i) {
    return "nhie_" + i;
  }

  function hostStart(code) {
    const deck = shuffledDeck(activeList(Store.getRoom(code).settings).length);
    Store.patchRoom(code, {
      gameType: "nhie",
      phase: "playing",
      round: { stmtIndex: 0, deck, phase: "voting", startedAt: Date.now() },
    });
  }

  // How many of the active list this room is actually playing through -
  // capped by settings.nhieStatementCount (null/0 = all of them).
  function effectiveCount(settings) {
    const list = activeList(settings);
    const wanted = settings.nhieStatementCount;
    return wanted ? Math.min(wanted, list.length) : list.length;
  }

  // Shared little toggle-row look, used both here and by the pre-game
  // rules screen below (same visual as the existing drinkToggle).
  function toggleRow(label, on, onToggle) {
    const row = document.createElement("div");
    row.className = "toggle-row card";
    row.style.marginBottom = "0.75rem";
    const labelEl = document.createElement("span");
    labelEl.textContent = label;
    const sw = document.createElement("div");
    sw.className = "switch" + (on ? " on" : "");
    sw.appendChild(document.createElement("div")).className = "knob";
    sw.onclick = () => onToggle(!on);
    row.appendChild(labelEl);
    row.appendChild(sw);
    return row;
  }

  function countRow(label, value, onChange) {
    const row = document.createElement("div");
    row.className = "card";
    row.style.marginBottom = "0.75rem";
    const labelEl = document.createElement("div");
    labelEl.className = "field-label";
    labelEl.textContent = label;
    row.appendChild(labelEl);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;";
    [5, 10, 15, null].forEach((opt) => {
      const active = (value || null) === opt;
      const b = document.createElement("button");
      b.className = "btn" + (active ? "" : " secondary");
      b.style.cssText = "padding:0.5rem 0.8rem;font-size:0.85rem;";
      b.textContent = opt === null ? t("common.all") : String(opt);
      b.onclick = () => onChange(opt);
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    return row;
  }

  function gradeRow(label, value, onChange) {
    const row = document.createElement("div");
    row.className = "card";
    row.style.marginBottom = "0.75rem";
    const labelEl = document.createElement("div");
    labelEl.className = "field-label";
    labelEl.textContent = label;
    row.appendChild(labelEl);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;";
    ["safe", "medium", "spicy"].forEach((opt) => {
      const active = (value || "safe") === opt;
      const b = document.createElement("button");
      b.className = "btn" + (active ? "" : " secondary");
      b.style.cssText = "padding:0.5rem 0.8rem;font-size:0.85rem;";
      b.textContent = t("games.nhie.rules.grade." + opt);
      b.onclick = () => onChange(opt);
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    return row;
  }

  // Pre-game rules screen (see app.js): `settings` is a mutable draft -
  // mutate it directly, then call rerender() to redraw this screen.
  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    container.appendChild(
      gradeRow(t("games.nhie.rules.gradeLabel"), settings.nhieGrade, (val) => {
        settings.nhieGrade = val;
        rerender();
      })
    );
    container.appendChild(
      toggleRow(t("games.nhie.rules.anonymousLabel"), settings.nhieAnonymous !== false, (val) => {
        settings.nhieAnonymous = val;
        rerender();
      })
    );
    container.appendChild(
      toggleRow(t("games.nhie.drinkToggleLabel"), !!settings.drinkMode, (val) => {
        settings.drinkMode = val;
        rerender();
      })
    );
    container.appendChild(
      countRow(t("games.nhie.rules.countLabel"), settings.nhieStatementCount, (val) => {
        settings.nhieStatementCount = val;
        rerender();
      })
    );
  }

  function drinkToggle(room, helpers) {
    const row = document.createElement("div");
    row.className = "toggle-row card";
    row.style.marginBottom = "1rem";
    const label = document.createElement("span");
    label.textContent = t("games.nhie.drinkToggleLabel");
    const sw = document.createElement("div");
    sw.className = "switch" + (room.settings.drinkMode ? " on" : "");
    sw.appendChild(document.createElement("div")).className = "knob";
    sw.onclick = () => {
      helpers.nextStep({ settings: { ...room.settings, drinkMode: !room.settings.drinkMode } });
      helpers.rerender();
    };
    row.appendChild(label);
    row.appendChild(sw);
    return row;
  }

  function renderHost(container, room, helpers) {
    const i = room.round.stmtIndex;
    const stmt = itemAt(room, i);
    container.innerHTML = "";
    if (!stmt) return;

    container.appendChild(drinkToggle(room, helpers));

    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "green";
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent = t("common.round") + " " + (i + 1) + " / " + effectiveCount(room.settings);
    stage.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.textContent = stmt;
    stage.appendChild(promptEl);
    container.appendChild(stage);

    const total = Object.keys(room.players).length;
    const resp = room.responses[roundKey(i)] || {};
    const answered = Object.keys(resp).length;

    if (room.round.phase === "voting") {
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${answered} / ${total} answered`;
      container.appendChild(note);
      const reveal = () => {
        helpers.nextStep({ round: { ...room.round, phase: "reveal" } });
        helpers.rerender();
      };
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, reveal, "snowboarder");

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("common.revealResults");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (total > 0 && answered >= total) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    stage.appendChild(confettiBurst());

    const haveCount = Object.values(resp).filter((r) => r.value).length;
    const pct = answered ? Math.round((haveCount / answered) * 100) : 0;

    const barRow = document.createElement("div");
    barRow.className = "bar-row";
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("div");
    fill.className = "fill";
    fill.style.width = pct + "%";
    fill.style.background = "var(--piste-green)";
    bar.appendChild(fill);
    const pctLabel = document.createElement("strong");
    pctLabel.className = "pop-in";
    pctLabel.textContent = pct + "%";
    barRow.appendChild(bar);
    barRow.appendChild(pctLabel);
    container.appendChild(barRow);

    const sub = document.createElement("p");
    sub.className = "center-note";
    sub.textContent = pct + "% " + t("games.nhie.resultLabel");
    container.appendChild(sub);

    if (room.settings.drinkMode) {
      const hint = document.createElement("p");
      hint.className = "center-note";
      hint.textContent = t("games.nhie.drinkHint");
      container.appendChild(hint);
    }

    if (room.settings.nhieAnonymous === false) {
      const names = Object.entries(resp)
        .filter(([, r]) => r.value)
        .map(([pid]) => (room.players[pid] || {}).name)
        .filter(Boolean);
      const who = document.createElement("p");
      who.className = "center-note";
      who.textContent = t("games.nhie.rules.whoSaidLabel") + " " + (names.length ? names.join(", ") : t("games.nhie.rules.nobodyLabel"));
      container.appendChild(who);
    }

    const isLast = i >= effectiveCount(room.settings) - 1;
    const btn = document.createElement("button");
    btn.className = "btn full";
    btn.style.marginTop = "1rem";
    btn.textContent = isLast ? t("common.playAgain") : t("common.nextRound");
    if (!isLast) btn.dataset.auto = "next";
    btn.onclick = () => {
      if (isLast) {
        helpers.endGame();
      } else {
        helpers.nextStep({ round: { deck: room.round.deck, stmtIndex: i + 1, phase: "voting", startedAt: Date.now() } });
      }
      helpers.rerender();
    };
    container.appendChild(btn);
  }

  function renderPlayer(container, room, playerId, helpers) {
    const i = room.round.stmtIndex;
    const stmt = itemAt(room, i);
    container.innerHTML = "";
    if (!stmt) return;

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (i + 1);
    container.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.15rem";
    promptEl.textContent = stmt;
    container.appendChild(promptEl);

    const mine = (room.responses[roundKey(i)] || {})[playerId];

    if (room.round.phase === "voting") {
      if (mine) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("common.waiting");
        container.appendChild(note);
        return;
      }
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "snowboarder");
      const row = document.createElement("div");
      row.className = "stack";
      row.style.marginTop = "1rem";
      const haveBtn = document.createElement("button");
      haveBtn.className = "btn full";
      haveBtn.textContent = t("games.nhie.have");
      haveBtn.onclick = () => helpers.submit(roundKey(i), true);
      const notBtn = document.createElement("button");
      notBtn.className = "btn secondary full";
      notBtn.textContent = t("games.nhie.haveNot");
      notBtn.onclick = () => helpers.submit(roundKey(i), false);
      row.appendChild(haveBtn);
      row.appendChild(notBtn);
      container.appendChild(row);
      return;
    }

    const note = document.createElement("p");
    note.className = "center-note";
    note.style.marginTop = "1rem";
    note.textContent = mine && mine.value ? t("games.nhie.youSaidHave") : t("games.nhie.youSaidNever");
    container.appendChild(note);
    if (room.round.phase === "reveal") return; // results added by app.js (revealMirror)
    const hint2 = document.createElement("p");
    hint2.className = "center-note";
    hint2.textContent = t("common.checkSharedGroup");
    container.appendChild(hint2);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    const everyone = Object.keys(room.players);
    if (r.phase === "voting") return missing(roundKey(r.stmtIndex), everyone);
    return [];
  }

  Games.nhie = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "nhie",
    meta: () => ({
      title: t("games.nhie.title"),
      subtitle: t("games.nhie.subtitle"),
      difficulty: t("games.nhie.difficulty"),
      markerColor: "green",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
  };
})();
