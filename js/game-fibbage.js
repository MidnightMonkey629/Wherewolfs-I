/*
 * Weird Fact About...: everyone writes a fake/funny answer to a
 * prompt, then votes for their favourite (can't vote your own).
 * Most votes wins the round. No "ground truth" is tracked - it's a
 * judged-by-the-room game, closer to Quiplash than true Fibbage.
 *
 * round = { promptIndex, phase: "writing" | "voting" | "reveal" }
 * responses keys:
 *   "weirdfact_<i>_answers" -> playerId -> { value: text }
 *   "weirdfact_<i>_votes"   -> playerId -> { value: votedForPlayerId }
 * settings.weirdfactRevealAuthor (default true - current behavior) -
 *   whether the reveal screen names who wrote each answer, or keeps it
 *   a permanent mystery for groups who'd rather just enjoy the guessing.
 * settings.weirdfactPromptCount (default null/falsy = the whole list).
 * settings.weirdfactGrade ("safe" | "medium" | "spicy", default "safe")
 * picks which prompt pool is active - same tiered-pool pattern as
 * game-madlibs.js's NAME_PROMPTS. All set once, before the game starts,
 * on the pre-game rules screen (renderRules below).
 */

(function () {
  let PROMPTS = { safe: [], medium: [], spicy: [] };
  ["safe", "medium", "spicy"].forEach((grade) => {
    trackLoad(fetch(`data/fibbage-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (PROMPTS[grade] = data)));
  });

  function activeList(settings) {
    return PROMPTS[settings.weirdfactGrade || "safe"] || [];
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

  function answerKey(i) {
    return "weirdfact_" + i + "_answers";
  }
  function voteKey(i) {
    return "weirdfact_" + i + "_votes";
  }

  function hostStart(code) {
    const deck = shuffledDeck(activeList(Store.getRoom(code).settings).length);
    Store.patchRoom(code, {
      gameType: "weirdfact",
      phase: "playing",
      round: { promptIndex: 0, deck, phase: "writing", startedAt: Date.now() },
    });
  }

  function effectiveCount(settings) {
    const list = activeList(settings);
    const wanted = settings.weirdfactPromptCount;
    return wanted ? Math.min(wanted, list.length) : list.length;
  }

  function tally(room, i) {
    const votes = room.responses[voteKey(i)] || {};
    const counts = {};
    Object.values(votes).forEach((v) => {
      counts[v.value] = (counts[v.value] || 0) + 1;
    });
    return counts;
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
      b.textContent = t("games.weirdfact.rules.grade." + opt);
      b.onclick = () => onChange(opt);
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    return row;
  }

  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    container.appendChild(
      gradeRow(t("games.weirdfact.rules.gradeLabel"), settings.weirdfactGrade, (val) => {
        settings.weirdfactGrade = val;
        rerender();
      })
    );
    container.appendChild(
      toggleRow(t("games.weirdfact.rules.revealAuthorLabel"), settings.weirdfactRevealAuthor !== false, (val) => {
        settings.weirdfactRevealAuthor = val;
        rerender();
      })
    );
    container.appendChild(
      countRow(t("games.weirdfact.rules.countLabel"), settings.weirdfactPromptCount, (val) => {
        settings.weirdfactPromptCount = val;
        rerender();
      })
    );
  }

  function renderHost(container, room, helpers) {
    const i = room.round.promptIndex;
    const prompt = itemAt(room, i);
    container.innerHTML = "";
    if (!prompt) return;

    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "red";
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent = t("common.round") + " " + (i + 1) + " / " + effectiveCount(room.settings);
    stage.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.textContent = prompt;
    stage.appendChild(promptEl);
    container.appendChild(stage);

    const total = Object.keys(room.players).length;

    if (room.round.phase === "writing") {
      const answered = Object.keys(room.responses[answerKey(i)] || {}).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${answered} / ${total} answered`;
      container.appendChild(note);
      const startVoting = () => {
        helpers.nextStep({ round: { ...room.round, phase: "voting", startedAt: Date.now() } });
        helpers.rerender();
      };
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, startVoting, "skier");

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("common.startVoting");
      btn.onclick = startVoting;
      btn.dataset.auto = "collect";
      if (total > 0 && answered >= total) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    const answers = room.responses[answerKey(i)] || {};
    const answerIds = Object.keys(answers);

    if (room.round.phase === "voting") {
      const voted = Object.keys(room.responses[voteKey(i)] || {}).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${voted} / ${total} voted`;
      container.appendChild(note);
      const reveal = () => {
        const counts = tally(room, i);
        const awards = {};
        Object.entries(counts).forEach(([pid, n]) => {
          awards[pid] = n * 50;
        });
        // every other player voted for the same answer: sweep bonus
        const sweep = sweepOf(room, counts);
        if (sweep) awards[sweep] = (awards[sweep] || 0) + SWEEP_BONUS;
        helpers.awardPoints(awards);
        helpers.nextStep({ round: { ...room.round, phase: "reveal", sweep } });
        helpers.rerender();
      };
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, reveal, "skier");

      const list = document.createElement("div");
      list.className = "stack";
      answerIds.forEach((pid) => {
        const card = document.createElement("div");
        card.className = "answer-card";
        card.textContent = answers[pid].value;
        list.appendChild(card);
      });
      container.appendChild(list);

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("common.revealResults");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (total > 0 && voted >= total) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    // reveal
    stage.appendChild(confettiBurst());
    const counts = tally(room, i);
    const maxVotes = Math.max(0, ...Object.values(counts));
    const list = document.createElement("div");
    list.className = "stack";
    answerIds
      .sort((a, b) => (counts[b] || 0) - (counts[a] || 0))
      .forEach((pid) => {
        const card = document.createElement("div");
        const n = counts[pid] || 0;
        card.className = "answer-card" + (n === maxVotes && maxVotes > 0 ? " winner" : "");
        card.innerHTML = "";
        const text = document.createElement("div");
        text.textContent = answers[pid].value + (n === maxVotes && maxVotes > 0 ? " ★" : "");
        const name = document.createElement("div");
        name.style.opacity = "0.7";
        name.style.fontSize = "0.8rem";
        name.textContent = room.settings.weirdfactRevealAuthor === false ? "" : room.players[pid] ? room.players[pid].name : "";
        const votes = document.createElement("div");
        votes.className = "votes";
        votes.textContent = n + " " + t(n === 1 ? "games.weirdfact.voteLabelOne" : "games.weirdfact.votesLabel");
        card.appendChild(text);
        card.appendChild(name);
        card.appendChild(votes);
        if (room.round.sweep === pid) card.appendChild(sweepBadge());
        card.dataset.reactKey = answerKey(i);
        card.dataset.pid = pid;
        list.appendChild(card);
      });
    container.appendChild(list);

    const sb = document.createElement("h2");
    sb.textContent = t("common.scoreboard");
    sb.style.marginTop = "1.5rem";
    container.appendChild(sb);
    container.appendChild(helpers.scoreboard());

    const isLast = i >= effectiveCount(room.settings) - 1;
    const btn = document.createElement("button");
    btn.className = "btn full";
    btn.style.marginTop = "1.5rem";
    btn.textContent = isLast ? t("common.playAgain") : t("common.nextRound");
    if (!isLast) btn.dataset.auto = "next";
    btn.onclick = () => {
      if (isLast) {
        helpers.endGame();
      } else {
        helpers.nextStep({
          round: { deck: room.round.deck, promptIndex: i + 1, phase: "writing", startedAt: Date.now() },
        });
      }
      helpers.rerender();
    };
    container.appendChild(btn);
  }

  function renderPlayer(container, room, playerId, helpers) {
    const i = room.round.promptIndex;
    const prompt = itemAt(room, i);
    container.innerHTML = "";
    if (!prompt) return;

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (i + 1);
    container.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.15rem";
    promptEl.textContent = prompt;
    container.appendChild(promptEl);

    if (room.round.phase === "writing") {
      const mine = (room.responses[answerKey(i)] || {})[playerId];
      if (mine) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("common.waiting");
        container.appendChild(note);
        return;
      }
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "skier");
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 140;
      input.placeholder = t("games.weirdfact.writePrompt");
      input.style.marginTop = "1rem";
      container.appendChild(input);
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "0.75rem";
      btn.textContent = t("games.weirdfact.submitAnswer");
      btn.onclick = () => {
        const val = input.value.trim();
        if (!val) return;
        helpers.submit(answerKey(i), val);
      };
      container.appendChild(btn);
      return;
    }

    if (room.round.phase === "voting") {
      const myVote = (room.responses[voteKey(i)] || {})[playerId];
      if (myVote) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("common.waiting");
        container.appendChild(note);
        return;
      }
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = t("games.weirdfact.votePrompt") + " " + t("games.weirdfact.cantVoteOwn");
      container.appendChild(note);
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "skier");

      const answers = room.responses[answerKey(i)] || {};
      const list = document.createElement("div");
      list.className = "stack";
      Object.entries(answers).forEach(([pid, r]) => {
        if (pid === playerId) return;
        const b = document.createElement("button");
        b.className = "option-btn";
        b.textContent = r.value;
        b.onclick = () => helpers.submit(voteKey(i), pid);
        list.appendChild(b);
      });
      container.appendChild(list);
      return;
    }

    // reveal: the results themselves are added below by app.js (revealMirror)
    if (room.round.phase === "reveal") return;
    const note = document.createElement("p");
    note.className = "center-note";
    note.textContent = t("common.checkSharedResults");
    container.appendChild(note);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    const everyone = Object.keys(room.players);
    if (r.phase === "writing") return missing(answerKey(r.promptIndex), everyone);
    if (r.phase === "voting") return missing(voteKey(r.promptIndex), everyone);
    return [];
  }

  Games.weirdfact = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "weirdfact",
    meta: () => ({
      title: t("games.weirdfact.title"),
      subtitle: t("games.weirdfact.subtitle"),
      difficulty: t("games.weirdfact.difficulty"),
      markerColor: "red",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
  };
})();
