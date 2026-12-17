/*
 * Two Truths and a Lie: one player at a time is "in the hot seat" and
 * writes two true statements plus one lie about themselves, in random
 * order so the position of the lie never gives it away. Everyone else
 * votes which one they think is the lie; the subject scores for every
 * player they fooled.
 *
 * round = {
 *   order,       // array of playerIds, captured once when the game starts
 *   playerIndex, // whose turn it is, index into `order`
 *   phase: "writing" | "voting" | "reveal",
 *   startedAt,
 * }
 * responses keys:
 *   "ttal_<i>"       -> { [subjectId]: { value: { statements: [s0,s1,s2], lieIndex } } }
 *   "ttal_<i>_votes" -> playerId -> { value: statementIndex }
 */

(function () {
  function roundKey(i) {
    return "ttal_" + i;
  }
  function voteKey(i) {
    return "ttal_" + i + "_votes";
  }

  function shuffledStatements(truthA, truthB, lie) {
    const items = [
      { text: truthA, isLie: false },
      { text: truthB, isLie: false },
      { text: lie, isLie: true },
    ];
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return {
      statements: items.map((it) => it.text),
      lieIndex: items.findIndex((it) => it.isLie),
    };
  }

  function hostStart(code) {
    const room = Store.getRoom(code);
    // random turn order, so it isn't always the first person to join who starts
    const order = Object.keys(room.players);
    for (let k = order.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [order[k], order[j]] = [order[j], order[k]];
    }
    Store.patchRoom(code, {
      gameType: "ttal",
      phase: "playing",
      round: { order, playerIndex: 0, phase: "writing", startedAt: Date.now() },
    });
  }

  // next turn that still belongs to someone in the room (-1 = none left)
  function nextIndex(room, from) {
    const order = room.round.order;
    for (let j = from + 1; j < order.length; j++) if (room.players[order[j]]) return j;
    return -1;
  }
  function goTo(room, helpers, j) {
    if (j < 0) helpers.endGame();
    else helpers.nextStep({ round: { ...room.round, playerIndex: j, phase: "writing", startedAt: Date.now() } });
    helpers.rerender();
  }

  function subjectId(room) {
    return room.round.order[room.round.playerIndex];
  }

  function renderHost(container, room, helpers) {
    const i = room.round.playerIndex;
    const subject = room.players[subjectId(room)];
    container.innerHTML = "";
    // the player whose turn it is was removed: skip to the next one
    if (!subject) return goTo(room, helpers, nextIndex(room, i));
    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "purple";
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent = t("common.round") + " " + (i + 1) + " / " + room.round.order.length;
    stage.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.6rem";
    promptEl.textContent = subject ? subject.name : "";
    stage.appendChild(promptEl);
    container.appendChild(stage);

    const entry = (room.responses[roundKey(i)] || {})[subjectId(room)];

    if (room.round.phase === "writing") {
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = entry
        ? "Got their statements - ready when you are."
        : "Waiting for " + (subject ? subject.name : "them") + " to write two truths and a lie...";
      container.appendChild(note);
      // No auto-advance here (see renderTimerBar in app.js): with no
      // entry yet there are no statements to vote on, so time running
      // out just shows "Time's up!" - the host still waits for the
      // subject's actual two-truths-and-a-lie before starting voting.
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "gondola");

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("common.startVoting");
      btn.disabled = !entry;
      btn.dataset.auto = "collect";
      if (entry) btn.dataset.ready = "1";
      btn.onclick = () => {
        if (!entry) return;
        helpers.nextStep({ round: { ...room.round, phase: "voting", startedAt: Date.now() } });
        helpers.rerender();
      };
      container.appendChild(btn);
      return;
    }

    const statements = entry ? entry.value.statements : [];

    if (room.round.phase === "voting") {
      const votes = room.responses[voteKey(i)] || {};
      const total = Object.keys(room.players).length - 1; // everyone but the subject
      const voted = Object.keys(votes).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${voted} / ${Math.max(total, 0)} voted`;
      container.appendChild(note);
      const reveal = () => {
        const lieIndex = entry.value.lieIndex;
        const awards = {};
        let fooled = 0;
        Object.entries(votes).forEach(([pid, r]) => {
          if (r.value === lieIndex) {
            awards[pid] = 50;
          } else {
            fooled++;
          }
        });
        if (fooled > 0) awards[subjectId(room)] = (awards[subjectId(room)] || 0) + fooled * 25;
        helpers.awardPoints(awards);
        helpers.nextStep({ round: { ...room.round, phase: "reveal" } });
        helpers.rerender();
      };
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, reveal, "gondola");

      const list = document.createElement("div");
      list.className = "stack";
      statements.forEach((s, idx) => {
        const card = document.createElement("div");
        card.className = "answer-card";
        card.textContent = idx + 1 + ". " + s;
        list.appendChild(card);
      });
      container.appendChild(list);

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("games.ttal.revealLie");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (total > 0 && voted >= total) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    // reveal
    stage.appendChild(confettiBurst());
    const lieIndex = entry ? entry.value.lieIndex : -1;
    const votes = room.responses[voteKey(i)] || {};
    const counts = [0, 0, 0];
    Object.values(votes).forEach((r) => {
      if (typeof r.value === "number") counts[r.value] = (counts[r.value] || 0) + 1;
    });
    const list = document.createElement("div");
    list.className = "stack";
    statements.forEach((s, idx) => {
      const card = document.createElement("div");
      card.className = "answer-card" + (idx === lieIndex ? " winner" : "");
      const text = document.createElement("div");
      text.textContent = idx + 1 + ". " + s + (idx === lieIndex ? "  — the lie!" : "");
      const votesEl = document.createElement("div");
      votesEl.className = "votes";
      votesEl.textContent = counts[idx] + " " + t("games.weirdfact.votesLabel");
      card.appendChild(text);
      card.appendChild(votesEl);
      list.appendChild(card);
    });
    container.appendChild(list);

    const sb = document.createElement("h2");
    sb.textContent = t("common.scoreboard");
    sb.style.marginTop = "1.5rem";
    container.appendChild(sb);
    container.appendChild(helpers.scoreboard());

    const next = nextIndex(room, i);
    const isLast = next < 0;
    const btn = document.createElement("button");
    btn.className = "btn full";
    btn.style.marginTop = "1.5rem";
    btn.textContent = isLast ? t("common.playAgain") : t("common.nextRound");
    if (!isLast) btn.dataset.auto = "next";
    btn.onclick = () => goTo(room, helpers, next);
    container.appendChild(btn);
  }

  function renderPlayer(container, room, playerId, helpers) {
    const i = room.round.playerIndex;
    const isSubject = playerId === subjectId(room);
    container.innerHTML = "";

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (i + 1);
    container.appendChild(kicker);

    if (room.round.phase === "writing") {
      if (!isSubject) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.style.marginTop = "1rem";
        note.textContent = t("games.ttal.someoneWriting");
        container.appendChild(note);
        return;
      }
      const already = (room.responses[roundKey(i)] || {})[playerId];
      if (already) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("common.waiting");
        container.appendChild(note);
        return;
      }
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "gondola");

      const label1 = document.createElement("span");
      label1.className = "field-label";
      label1.textContent = t("games.ttal.truth1");
      const input1 = document.createElement("input");
      input1.type = "text";
      input1.maxLength = 100;

      const label2 = document.createElement("span");
      label2.className = "field-label";
      label2.textContent = t("games.ttal.truth2");
      const input2 = document.createElement("input");
      input2.type = "text";
      input2.maxLength = 100;

      const label3 = document.createElement("span");
      label3.className = "field-label";
      label3.textContent = t("games.ttal.lieLabel");
      const input3 = document.createElement("input");
      input3.type = "text";
      input3.maxLength = 100;

      const form = document.createElement("div");
      form.className = "stack";
      form.style.marginTop = "1rem";
      [label1, input1, label2, input2, label3, input3].forEach((n) => form.appendChild(n));
      container.appendChild(form);

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("games.ttal.lockIn");
      btn.onclick = () => {
        const a = input1.value.trim();
        const b = input2.value.trim();
        const c = input3.value.trim();
        if (!a || !b || !c) return;
        helpers.submit(roundKey(i), shuffledStatements(a, b, c));
      };
      container.appendChild(btn);
      return;
    }

    const entry = (room.responses[roundKey(i)] || {})[subjectId(room)];
    const statements = entry ? entry.value.statements : [];

    if (room.round.phase === "voting") {
      if (isSubject) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("games.ttal.youKnow");
        container.appendChild(note);
        return;
      }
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
      note.textContent = t("games.ttal.whichLie");
      container.appendChild(note);
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "gondola");

      const list = document.createElement("div");
      list.className = "stack";
      statements.forEach((s, idx) => {
        const b = document.createElement("button");
        b.className = "option-btn";
        b.textContent = s;
        b.onclick = () => helpers.submit(voteKey(i), idx);
        list.appendChild(b);
      });
      container.appendChild(list);
      return;
    }

    // reveal
    if (isSubject) {
      const votes = room.responses[voteKey(i)] || {};
      const total = Object.keys(room.players).length - 1;
      const fooled = Object.values(votes).filter((r) => r.value !== entry.value.lieIndex).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.style.marginTop = "1rem";
      note.textContent = t("games.ttal.youFooled").replace("{n}", fooled).replace("{total}", Math.max(total, 0));
      container.appendChild(note);
      return;
    }
    const myVote = (room.responses[voteKey(i)] || {})[playerId];
    const correct = myVote && myVote.value === entry.value.lieIndex;
    const note = document.createElement("p");
    note.className = "center-note";
    note.style.marginTop = "1rem";
    note.textContent = myVote
      ? correct
        ? t("games.ttal.gotIt")
        : t("games.ttal.fooledYou")
      : t("games.ttal.noVote");
    container.appendChild(note);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    const everyone = Object.keys(room.players);
    const subject = subjectId(room);
    if (r.phase === "writing") return missing(roundKey(r.playerIndex), [subject]);
    if (r.phase === "voting") return missing(voteKey(r.playerIndex), everyone.filter((id) => id !== subject));
    return [];
  }

  Games.ttal = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "ttal",
    meta: () => ({
      title: t("games.ttal.title"),
      subtitle: t("games.ttal.subtitle"),
      difficulty: t("games.ttal.difficulty"),
      markerColor: "purple",
    }),
    hostStart,
    renderHost,
    renderPlayer,
  };
})();
