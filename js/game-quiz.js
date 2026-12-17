/*
 * Peak Knowledge (was Pistequiz): timed multiple-choice knowledge run.
 * round = { qIndex, phase: "answering" | "reveal", startedAt }
 * responses key: "quiz_<qIndex>" -> playerId -> { value: optionIndex }
 * settings.quizNamesVisible (default false) - reveal screen also lists
 *   who answered what, not just the scoreboard.
 * settings.quizSpeedBonus (default false) - faster correct answers score
 *   more (same formula as game-draw.js) instead of a flat 100; only takes
 *   effect when the generic round timer is actually on, since the bonus
 *   needs a real duration to measure speed against.
 * settings.quizQuestionCount (default null/falsy = the whole list).
 * settings.quizGrade ("safe" | "medium" | "spicy", default "safe") picks
 * which question pool is active - same tiered-pool pattern as
 * game-madlibs.js's NAME_PROMPTS. All four are set once, before the game
 * starts, on the pre-game rules screen (renderRules below).
 */

(function () {
  let QUESTIONS = { safe: [], medium: [], spicy: [] };
  ["safe", "medium", "spicy"].forEach((grade) => {
    trackLoad(fetch(`data/quiz-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (QUESTIONS[grade] = data)));
  });

  function activeList(settings) {
    return QUESTIONS[settings.quizGrade || "safe"] || [];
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

  function roundKey(qIndex) {
    return "quiz_" + qIndex;
  }

  function hostStart(code) {
    const deck = shuffledDeck(activeList(Store.getRoom(code).settings).length);
    Store.patchRoom(code, {
      gameType: "quiz",
      phase: "playing",
      round: { qIndex: 0, deck, phase: "answering", startedAt: Date.now() },
    });
  }

  function effectiveCount(settings) {
    const list = activeList(settings);
    const wanted = settings.quizQuestionCount;
    return wanted ? Math.min(wanted, list.length) : list.length;
  }

  function scoreRound(room, qIndex, correctOption, helpers) {
    const resp = room.responses[roundKey(qIndex)] || {};
    const awards = {};
    const durationMs = (room.settings.timerSeconds || 0) * 1000;
    const useSpeedBonus = room.settings.quizSpeedBonus && durationMs > 0;
    Object.entries(resp).forEach(([playerId, r]) => {
      if (r.value !== correctOption) return;
      if (useSpeedBonus) {
        const frac = Math.max(0, Math.min(1, (r.submittedAt - room.round.startedAt) / durationMs));
        awards[playerId] = Math.round(100 - 60 * frac);
      } else {
        awards[playerId] = 100;
      }
    });
    helpers.awardPoints(awards);
  }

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
      b.textContent = t("games.quiz.rules.grade." + opt);
      b.onclick = () => onChange(opt);
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    return row;
  }

  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    container.appendChild(
      gradeRow(t("games.quiz.rules.gradeLabel"), settings.quizGrade, (val) => {
        settings.quizGrade = val;
        rerender();
      })
    );
    container.appendChild(
      toggleRow(t("games.quiz.rules.namesVisibleLabel"), !!settings.quizNamesVisible, (val) => {
        settings.quizNamesVisible = val;
        rerender();
      })
    );
    container.appendChild(
      toggleRow(t("games.quiz.rules.speedBonusLabel"), !!settings.quizSpeedBonus, (val) => {
        settings.quizSpeedBonus = val;
        rerender();
      })
    );
    container.appendChild(
      countRow(t("games.quiz.rules.countLabel"), settings.quizQuestionCount, (val) => {
        settings.quizQuestionCount = val;
        rerender();
      })
    );
  }

  function renderHost(container, room, helpers) {
    const q = itemAt(room, room.round.qIndex);
    if (!q) {
      container.innerHTML = "";
      container.appendChild(document.createElement("p"));
      return;
    }
    const answeredCount = Object.keys(room.responses[roundKey(room.round.qIndex)] || {}).length;
    const totalPlayers = Object.keys(room.players).length;

    container.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "blue";

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent =
      t("common.round") + " " + (room.round.qIndex + 1) + " / " + effectiveCount(room.settings);
    stage.appendChild(kicker);

    const prompt = document.createElement("div");
    prompt.className = "prompt";
    prompt.textContent = q.q;
    stage.appendChild(prompt);

    if (room.round.phase === "answering") {
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${answeredCount} / ${totalPlayers} answered`;
      stage.appendChild(note);
      const reveal = () => {
        helpers.nextStep({ round: { ...room.round, phase: "reveal" } });
        scoreRound(room, room.round.qIndex, q.correct, helpers);
        helpers.rerender();
      };
      renderTimerBar(stage, room.round.startedAt, room.settings.timerSeconds, reveal, "gondola");

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("common.revealAnswer");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (totalPlayers > 0 && answeredCount >= totalPlayers) btn.dataset.ready = "1";
      stage.appendChild(btn);
    } else {
      stage.appendChild(confettiBurst());
      const grid = document.createElement("div");
      grid.className = "option-grid";
      q.options.forEach((opt, i) => {
        const o = document.createElement("div");
        o.className = "option-btn" + (i === q.correct ? " correct" : "");
        o.textContent = opt;
        grid.appendChild(o);
      });
      stage.appendChild(grid);

      if (room.settings.quizNamesVisible) {
        const resp = room.responses[roundKey(room.round.qIndex)] || {};
        const list = document.createElement("div");
        list.className = "stack";
        list.style.marginTop = "0.75rem";
        Object.entries(resp).forEach(([pid, r]) => {
          const p = room.players[pid];
          if (!p) return;
          const card = document.createElement("div");
          card.className = "answer-card";
          const correct = r.value === q.correct;
          card.textContent = p.name + ": " + q.options[r.value] + (correct ? " ✓" : " ✗");
          list.appendChild(card);
        });
        stage.appendChild(list);
      }

      const sb = document.createElement("h2");
      sb.textContent = t("common.scoreboard");
      sb.style.marginTop = "1.5rem";
      const scoreboardWrap = document.createElement("div");
      scoreboardWrap.appendChild(helpers.scoreboard());

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1.5rem";
      const isLast = room.round.qIndex >= effectiveCount(room.settings) - 1;
      btn.textContent = isLast ? t("common.playAgain") : t("common.nextRound");
      if (!isLast) btn.dataset.auto = "next";
      btn.onclick = () => {
        if (isLast) {
          helpers.endGame();
        } else {
          helpers.nextStep({
            round: { deck: room.round.deck, qIndex: room.round.qIndex + 1, phase: "answering", startedAt: Date.now() },
          });
        }
        helpers.rerender();
      };

      container.appendChild(stage);
      container.appendChild(sb);
      container.appendChild(scoreboardWrap);
      container.appendChild(btn);
      return;
    }
    container.appendChild(stage);
  }

  function renderPlayer(container, room, playerId, helpers) {
    const q = itemAt(room, room.round.qIndex);
    container.innerHTML = "";
    if (!q) return;

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (room.round.qIndex + 1);
    container.appendChild(kicker);

    // the question itself, so players can read it without the shared screen
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.15rem";
    promptEl.style.marginBottom = "1rem";
    promptEl.textContent = q.q;
    container.appendChild(promptEl);

    const myResponse = (room.responses[roundKey(room.round.qIndex)] || {})[playerId];

    if (room.round.phase === "reveal") {
      const result = document.createElement("h2");
      const correct = myResponse && myResponse.value === q.correct;
      result.textContent = myResponse
        ? correct
          ? t("games.quiz.correct")
          : t("games.quiz.incorrect")
        : t("games.quiz.incorrect");
      container.appendChild(result);
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = t("games.quiz.correctAnswerWas") + " " + q.options[q.correct];
      container.appendChild(note);
      return;
    }

    if (myResponse) {
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = t("common.waiting");
      container.appendChild(note);
      return;
    }

    renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "gondola");

    const grid = document.createElement("div");
    grid.className = "option-grid";
    q.options.forEach((opt, i) => {
      const b = document.createElement("button");
      b.className = "option-btn";
      b.textContent = opt;
      b.onclick = () => {
        helpers.submit(roundKey(room.round.qIndex), i);
      };
      grid.appendChild(b);
    });
    container.appendChild(grid);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    const everyone = Object.keys(room.players);
    if (r.phase === "answering") return missing(roundKey(r.qIndex), everyone);
    return [];
  }

  Games.quiz = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "quiz",
    // meta is a function, not a plain object, because this file runs
    // before I18N has loaded its strings — call it only once the app
    // is actually rendering (after I18N.load() has resolved).
    meta: () => ({
      title: t("games.quiz.title"),
      subtitle: t("games.quiz.subtitle"),
      difficulty: t("games.quiz.difficulty"),
      markerColor: "blue",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
  };
})();
