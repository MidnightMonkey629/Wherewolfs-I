/*
 * Blank Slope (was Vul de Zin Aan; fill in the blank): players complete a sentence that
 * has one blank, then vote for the funniest one (never their own).
 *
 * Two ways to play, picked before the game:
 *
 * CLASSIC (default) - everyone answers the same prompt, everyone votes.
 *   round = { promptIndex, item: { k, i }, subject, bag, lastSubject,
 *             deck: [{ k, i }], phase: "writing" | "voting" | "reveal", sweep }
 *   responses "madlibs_<i>_answers" / "madlibs_<i>_votes" (as before).
 *
 * DUEL (settings.madlibsDuel, 4+ players) - Quiplash style: every prompt
 *   goes to exactly two players, the others vote between the two answers.
 *   3 rounds; everyone writes 2 prompts per round (1 from 7 players up).
 *   round = { mode: "duel", r: 1..3, phase: "writing" | "voting" |
 *             "reveal" | "scores", m: matchup index, prompts: [{ k, i,
 *             subject, w: [a, b] }], pPos, nPos, pdeck, ndeck, bag,
 *             lastSubject, result }
 *   responses "mlduel_<r>_<j>" (answers) / "mlduelv_<r>_<j>" (votes).
 *   Votes are worth more each round (x1, x2, x3). A 1-1 tie simply gives
 *   both the points of one vote. Sweep bonus only with 3+ voters, so not
 *   with 4 players (2 voters makes a sweep far too easy).
 *
 * NAME PROMPTS (settings.madlibsRoast: "off" | "some" | "often" | "only",
 *   default "some"): prompts that already contain a player's name -
 *   "{name}'s secret talent on the chairlift: ___". The name comes from a
 *   fair draw: every player once before anyone twice (a bag), never the
 *   same person twice in a row, never a prompt about yourself (the
 *   subject doesn't write that one, but does vote). Needs 3+ players.
 *   Lists: data/madlibs-roast-<grade>-en.json, grade = madlibsGrade.
 *
 * The older "names mode" (settings.madlibsNamesMode) swaps the normal list
 * for "Most likely to... ___" prompts where the answer is a name. Name
 * prompts mix in the same way; the answer box hints "Type any name..."
 * or "Fill in the blank" per prompt.
 *
 * Points rise during a game: votes count x1 in the first third of the
 * prompts, x2 in the second, x3 in the last (classic), or x round number
 * (duel). Answer cards in a reveal carry data-react-key / data-pid, so
 * app.js can add emoji reactions per answer.
 */

(function () {
  const GRADES = ["safe", "medium", "spicy"];
  let PROMPTS = { safe: [], medium: [], spicy: [] };
  let NAME_PROMPTS = { safe: [], medium: [], spicy: [] };
  let ROAST = { safe: [], medium: [], spicy: [] };
  GRADES.forEach((grade) => {
    trackLoad(fetch(`data/madlibs-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (PROMPTS[grade] = data)));
    trackLoad(fetch(`data/madlibs-names-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (NAME_PROMPTS[grade] = data)));
    trackLoad(fetch(`data/madlibs-roast-${grade}-en.json`)
      .then(jsonOrThrow)
      .then((data) => (ROAST[grade] = data)));
  });

  const DUEL_ROUNDS = 3;
  const DUEL_MIN = 4;
  const VOTE_POINTS = 50;
  const ROAST_RATIO = { off: 0, some: 1 / 3, often: 2 / 3, only: 1 };

  // ---------- keys ----------
  function answerKey(i) {
    return "madlibs_" + i + "_answers";
  }
  function voteKey(i) {
    return "madlibs_" + i + "_votes";
  }
  function duelAnswerKey(r, j) {
    return "mlduel_" + r + "_" + j;
  }
  function duelVoteKey(r, j) {
    return "mlduelv_" + r + "_" + j;
  }

  // ---------- helpers ----------
  function shuffled(arr) {
    const a = arr.slice();
    for (let k = a.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [a[k], a[j]] = [a[j], a[k]];
    }
    return a;
  }
  function range(n) {
    return Array.from({ length: n }, (_, k) => k);
  }
  function grade(settings) {
    return settings.madlibsGrade || "safe";
  }
  function roastMode(settings) {
    return settings.madlibsRoast || "some";
  }
  function baseList(settings) {
    if (settings.madlibsNamesMode) return NAME_PROMPTS[settings.madlibsNamesGrade || "safe"] || [];
    return PROMPTS[grade(settings)] || [];
  }
  // name prompts follow the tier that is in use: the names-mode tier when
  // "most likely to" is on, the normal one otherwise
  function roastList(settings) {
    const g = settings.madlibsNamesMode ? settings.madlibsNamesGrade || "safe" : grade(settings);
    return ROAST[g] || [];
  }
  // hint in the answer box: a name for a "most likely to" prompt, a joke
  // for everything else (name prompts included)
  function answerHint(settings, item) {
    return settings.madlibsNamesMode && item && item.k === "p"
      ? t("games.madlibs.chooseNamePrompt")
      : t("games.madlibs.writePrompt");
  }
  // the sentence for an item; {name} filled in when there is a subject
  function itemText(room, item, subject) {
    if (!item) return "";
    const list = item.k === "n" ? roastList(room.settings) : baseList(room.settings);
    const raw = list[item.i] || "";
    const p = subject && room.players[subject];
    return raw.split("{name}").join(p ? p.name : "___");
  }
  function fillBlank(prompt, answer) {
    return prompt.replace("___", answer || "___");
  }
  // which of a game's items are name prompts: an even spread (every 3rd,
  // 2 of every 3, or all) starting at a random spot
  function isRoastSlot(mode, slot, offset) {
    if (mode === "only") return true;
    if (mode === "some") return (slot + offset) % 3 === 0;
    if (mode === "often") return (slot + offset) % 3 !== 0;
    return false;
  }

  // Fair draw of a subject: a bag with everyone once; refilled when empty.
  // Skips people who left, the excluded writers and (if possible) the last
  // subject. Returns { subject, bag } or null when nobody fits.
  function drawSubject(room, bag, lastSubject, exclude) {
    const present = Object.keys(room.players);
    let b = (bag || []).filter((id) => room.players[id]);
    const fits = (id) => !exclude.includes(id);
    const pick = (list) => {
      const ok = list.filter(fits);
      const notLast = ok.filter((id) => id !== lastSubject);
      return notLast[0] || ok[0] || null;
    };
    let choice = pick(b);
    if (!choice) {
      b = shuffled(present);
      choice = pick(b);
    }
    if (!choice) return null;
    return { subject: choice, bag: b.filter((id) => id !== choice) };
  }

  function tally(votes) {
    const counts = {};
    Object.values(votes || {}).forEach((v) => {
      counts[v.value] = (counts[v.value] || 0) + 1;
    });
    return counts;
  }

  // ---------- rules screen ----------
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

  function choiceRow(label, options, value, onChange, hint) {
    const row = document.createElement("div");
    row.className = "card";
    row.style.marginBottom = "0.75rem";
    const labelEl = document.createElement("div");
    labelEl.className = "field-label";
    labelEl.textContent = label;
    row.appendChild(labelEl);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;";
    options.forEach(([opt, text]) => {
      const b = document.createElement("button");
      b.className = "btn" + (value === opt ? "" : " secondary");
      b.style.cssText = "padding:0.5rem 0.8rem;font-size:0.85rem;";
      b.textContent = text;
      b.onclick = () => onChange(opt);
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    if (hint) {
      const h = document.createElement("p");
      h.className = "center-note";
      h.style.cssText = "padding:0.5rem 0 0;text-align:left;";
      h.textContent = hint;
      row.appendChild(h);
    }
    return row;
  }

  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    const set = (key) => (val) => {
      settings[key] = val;
      rerender();
    };
    container.appendChild(
      toggleRow(t("games.madlibs.rules.duelLabel"), !!settings.madlibsDuel, set("madlibsDuel"))
    );
    if (settings.madlibsDuel) {
      const p = document.createElement("p");
      p.className = "center-note";
      p.style.cssText = "padding:0 0 0.75rem;text-align:left;";
      p.textContent = t("games.madlibs.rules.duelHint");
      container.appendChild(p);
    }
    if (!settings.madlibsNamesMode) {
      container.appendChild(
        choiceRow(
          t("games.madlibs.rules.gradeLabel"),
          GRADES.map((g) => [g, t("games.madlibs.rules.grade." + g)]),
          grade(settings),
          set("madlibsGrade")
        )
      );
    }
    container.appendChild(
      choiceRow(
        t("games.madlibs.rules.roastLabel"),
        ["off", "some", "often", "only"].map((o) => [o, t("games.madlibs.rules.roast." + o)]),
        roastMode(settings),
        set("madlibsRoast"),
        t("games.madlibs.rules.roastHint")
      )
    );
    container.appendChild(
      toggleRow(t("games.madlibs.rules.revealAuthorLabel"), settings.madlibsRevealAuthor !== false, set("madlibsRevealAuthor"))
    );
    if (!settings.madlibsDuel) {
      container.appendChild(
        choiceRow(
          t("games.madlibs.rules.countLabel"),
          [5, 10, 15, null].map((o) => [o, o === null ? t("common.all") : String(o)]),
          settings.madlibsPromptCount || null,
          set("madlibsPromptCount")
        )
      );
    }
    container.appendChild(
      toggleRow(t("games.madlibs.rules.namesLabel"), !!settings.madlibsNamesMode, set("madlibsNamesMode"))
    );
    if (settings.madlibsNamesMode) {
      container.appendChild(
        choiceRow(
          t("games.madlibs.rules.namesGradeLabel"),
          GRADES.map((g) => [g, t("games.madlibs.rules.grade." + g)]),
          settings.madlibsNamesGrade || "safe",
          set("madlibsNamesGrade")
        )
      );
    }
  }

  // =====================================================================
  // CLASSIC
  // =====================================================================
  function classicCount(settings) {
    const mode = roastMode(settings);
    const total = baseList(settings).length + (mode === "off" ? 0 : roastList(settings).length);
    const wanted = settings.madlibsPromptCount;
    if (wanted) return Math.min(wanted, total);
    // "All": the whole normal list (or the whole name list with "only")
    return mode === "only" ? roastList(settings).length : baseList(settings).length;
  }

  // the list of items for a whole game: normal prompts with name prompts
  // mixed in at the chosen rate, each list shuffled, nothing repeated
  function classicDeck(settings) {
    const count = classicCount(settings);
    const mode = roastMode(settings);
    const p = shuffled(range(baseList(settings).length));
    const n = shuffled(range(roastList(settings).length));
    const offset = Math.floor(Math.random() * 3);
    const deck = [];
    for (let slot = 0; slot < count; slot++) {
      const wantRoast = mode !== "off" && isRoastSlot(mode, slot, offset);
      if (wantRoast && n.length) deck.push({ k: "n", i: n.shift() });
      else if (p.length) deck.push({ k: "p", i: p.shift() });
      else if (n.length) deck.push({ k: "n", i: n.shift() });
    }
    return deck;
  }

  // round fields for item i: a name prompt gets its subject here (needs 3+
  // players; with fewer it is swapped for a normal prompt)
  function classicItemRound(room, deck, i, bag, lastSubject) {
    let item = deck[i];
    let subject = null;
    if (item && item.k === "n") {
      const drawn = Object.keys(room.players).length >= 3 ? drawSubject(room, bag, lastSubject, []) : null;
      if (drawn) {
        subject = drawn.subject;
        bag = drawn.bag;
        lastSubject = subject;
      } else {
        const used = new Set(deck.filter((d) => d.k === "p").map((d) => d.i));
        const spare = shuffled(range(baseList(room.settings).length)).find((x) => !used.has(x));
        item = spare !== undefined ? { k: "p", i: spare } : item;
      }
    }
    return { promptIndex: i, item, subject, bag, lastSubject, deck };
  }

  function classicTier(room, i) {
    const count = Math.max(1, (room.round.deck || []).length);
    return 1 + Math.min(2, Math.floor((3 * i) / count));
  }

  function writersOf(room) {
    return Object.keys(room.players).filter((id) => id !== room.round.subject);
  }

  function classicPrompt(room) {
    return itemText(room, room.round.item, room.round.subject);
  }

  function tierNote(tier) {
    if (tier < 2) return null;
    const n = document.createElement("div");
    n.className = "tier-note";
    n.textContent = t(tier === 2 ? "games.madlibs.doublePoints" : "games.madlibs.triplePoints");
    return n;
  }

  function renderClassicHost(container, room, helpers) {
    const i = room.round.promptIndex;
    const prompt = classicPrompt(room);
    container.innerHTML = "";
    if (!prompt) return;
    // the subject of a name prompt left: draw someone else
    if (room.round.subject && !room.players[room.round.subject] && room.round.phase === "writing") {
      helpers.nextStep({ round: { ...room.round, ...classicItemRound(room, room.round.deck, i, room.round.bag, null), phase: "writing", startedAt: Date.now() } });
      return helpers.rerender();
    }
    const tier = classicTier(room, i);

    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "mustard";
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent = t("common.round") + " " + (i + 1) + " / " + room.round.deck.length;
    stage.appendChild(kicker);
    const tn = tierNote(tier);
    if (tn) stage.appendChild(tn);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.textContent = prompt;
    stage.appendChild(promptEl);
    container.appendChild(stage);

    const everyone = Object.keys(room.players);
    const writers = writersOf(room);

    if (room.round.phase === "writing") {
      const answers = room.responses[answerKey(i)] || {};
      const answered = writers.filter((id) => answers[id]).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${answered} / ${writers.length} answered`;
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
      if (writers.length > 0 && answered >= writers.length) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    const answers = room.responses[answerKey(i)] || {};
    const answerIds = Object.keys(answers);
    // someone can vote if there is an answer that isn't theirs
    const voters = everyone.filter((id) => answerIds.some((a) => a !== id));

    if (room.round.phase === "voting") {
      const votes = room.responses[voteKey(i)] || {};
      const voted = voters.filter((id) => votes[id]).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.textContent = `${voted} / ${voters.length} voted`;
      container.appendChild(note);
      const reveal = () => {
        const counts = tally(room.responses[voteKey(i)]);
        const awards = {};
        Object.entries(counts).forEach(([pid, n]) => {
          awards[pid] = n * VOTE_POINTS * tier;
        });
        const sweep = sweepOf(room, counts);
        if (sweep) awards[sweep] = (awards[sweep] || 0) + SWEEP_BONUS * tier;
        helpers.awardPoints(awards);
        helpers.nextStep({ round: { ...room.round, phase: "reveal", sweep } });
        helpers.rerender();
      };
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, reveal, "skier");
      const list = document.createElement("div");
      list.className = "stack";
      shuffledStable(answerIds, i).forEach((pid) => {
        const card = document.createElement("div");
        card.className = "answer-card";
        card.textContent = fillBlank(prompt, answers[pid].value);
        list.appendChild(card);
      });
      container.appendChild(list);
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("common.revealResults");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (voters.length > 0 && voted >= voters.length) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    // reveal
    stage.appendChild(confettiBurst());
    const counts = tally(room.responses[voteKey(i)]);
    const maxVotes = Math.max(0, ...Object.values(counts));
    const list = document.createElement("div");
    list.className = "stack";
    answerIds
      .sort((a, b) => (counts[b] || 0) - (counts[a] || 0))
      .forEach((pid) => {
        const win = counts[pid] === maxVotes && maxVotes > 0;
        list.appendChild(
          resultCard(room, {
            text: fillBlank(prompt, answers[pid].value) + (win ? " ★" : ""),
            pid,
            votes: counts[pid] || 0,
            points: (counts[pid] || 0) * VOTE_POINTS * tier + (room.round.sweep === pid ? SWEEP_BONUS * tier : 0),
            win,
            sweep: room.round.sweep === pid,
            sweepPoints: SWEEP_BONUS * tier,
            reactKey: answerKey(i),
          })
        );
      });
    container.appendChild(list);

    const sb = document.createElement("h2");
    sb.textContent = t("common.scoreboard");
    sb.style.marginTop = "1.5rem";
    container.appendChild(sb);
    container.appendChild(helpers.scoreboard());

    const isLast = i >= room.round.deck.length - 1;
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
          round: {
            ...classicItemRound(room, room.round.deck, i + 1, room.round.bag, room.round.lastSubject),
            phase: "writing",
            startedAt: Date.now(),
          },
        });
      }
      helpers.rerender();
    };
    container.appendChild(btn);
  }

  // answers in the same (random-looking) order on every screen
  function shuffledStable(ids, seed) {
    const h = (s) => {
      let x = 2166136261 ^ seed;
      for (let k = 0; k < s.length; k++) x = Math.imul(x ^ s.charCodeAt(k), 16777619);
      return x >>> 0;
    };
    return ids.slice().sort((a, b) => h(a) - h(b));
  }

  // one answer in a reveal (classic and duel)
  function resultCard(room, o) {
    const card = document.createElement("div");
    card.className = "answer-card" + (o.win ? " winner" : "");
    card.dataset.reactKey = o.reactKey;
    card.dataset.pid = o.pid;
    const text = document.createElement("div");
    text.textContent = o.text;
    card.appendChild(text);
    const name = document.createElement("div");
    name.style.opacity = "0.7";
    name.style.fontSize = "0.8rem";
    name.textContent = room.settings.madlibsRevealAuthor === false ? "" : room.players[o.pid] ? room.players[o.pid].name : "";
    card.appendChild(name);
    const votes = document.createElement("div");
    votes.className = "votes";
    votes.textContent =
      o.votes + " " + t(o.votes === 1 ? "games.weirdfact.voteLabelOne" : "games.weirdfact.votesLabel") +
      (o.points ? " · +" + o.points : "");
    card.appendChild(votes);
    if (o.sweep) {
      const b = sweepBadge();
      b.textContent = t("common.sweep").replace("{n}", o.sweepPoints);
      card.appendChild(b);
    }
    return card;
  }

  function waitNote(text) {
    const note = document.createElement("p");
    note.className = "center-note";
    note.textContent = text;
    return note;
  }

  function answerInput(container, placeholder, onSubmit) {
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.placeholder = placeholder;
    input.style.marginTop = "1rem";
    container.appendChild(input);
    const btn = document.createElement("button");
    btn.className = "btn full";
    btn.style.marginTop = "0.75rem";
    btn.textContent = t("games.madlibs.submitAnswer");
    const go = () => {
      const val = input.value.trim();
      if (val) onSubmit(val);
    };
    btn.onclick = go;
    input.addEventListener("keydown", (e) => e.key === "Enter" && go());
    container.appendChild(btn);
  }

  function renderClassicPlayer(container, room, playerId, helpers) {
    const i = room.round.promptIndex;
    const prompt = classicPrompt(room);
    container.innerHTML = "";
    if (!prompt) return;
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (i + 1);
    container.appendChild(kicker);
    const tn = tierNote(classicTier(room, i));
    if (tn) container.appendChild(tn);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.15rem";
    promptEl.textContent = prompt;
    container.appendChild(promptEl);

    if (room.round.phase === "writing") {
      if (room.round.subject === playerId) {
        container.appendChild(waitNote(t("games.madlibs.aboutYou")));
        return;
      }
      if ((room.responses[answerKey(i)] || {})[playerId]) {
        container.appendChild(waitNote(t("common.waiting")));
        return;
      }
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "skier");
      answerInput(container, answerHint(room.settings, room.round.item), (val) => helpers.submit(answerKey(i), val));
      return;
    }

    if (room.round.phase === "voting") {
      if ((room.responses[voteKey(i)] || {})[playerId]) {
        container.appendChild(waitNote(t("common.waiting")));
        return;
      }
      container.appendChild(waitNote(t("games.madlibs.votePrompt")));
      renderTimerBar(container, room.round.startedAt, room.settings.timerSeconds, undefined, "skier");
      const answers = room.responses[answerKey(i)] || {};
      const list = document.createElement("div");
      list.className = "stack";
      shuffledStable(Object.keys(answers), i).forEach((pid) => {
        if (pid === playerId) return;
        const b = document.createElement("button");
        b.className = "option-btn";
        b.textContent = fillBlank(prompt, answers[pid].value);
        b.onclick = () => helpers.submit(voteKey(i), pid);
        list.appendChild(b);
      });
      container.appendChild(list);
    }
    // reveal: results are added below by app.js (revealMirror)
  }

  // =====================================================================
  // DUEL
  // =====================================================================
  // pairs for one round: with 2 prompts each, players sit in a random ring
  // and each neighbour pair shares a prompt; with 1 each (7+ players) they
  // are paired off, and with an odd number the first player gets two
  function duelPairs(ids) {
    const p = shuffled(ids);
    const n = p.length;
    const pairs = [];
    if (n < 7) {
      for (let j = 0; j < n; j++) pairs.push([p[j], p[(j + 1) % n]]);
    } else {
      for (let j = 0; j + 1 < n; j += 2) pairs.push([p[j], p[j + 1]]);
      if (n % 2) pairs.push([p[n - 1], p[0]]);
    }
    return pairs;
  }

  function duelRound(room, base, r) {
    const mode = roastMode(room.settings);
    const ids = Object.keys(room.players);
    const pairs = duelPairs(ids);
    let { pPos, nPos, bag, lastSubject } = base;
    const offset = Math.floor(Math.random() * 3);
    const prompts = pairs.map((w, j) => {
      if (mode !== "off" && isRoastSlot(mode, j, offset) && nPos < base.ndeck.length) {
        const drawn = drawSubject(room, bag, lastSubject, w);
        if (drawn) {
          bag = drawn.bag;
          lastSubject = drawn.subject;
          return { k: "n", i: base.ndeck[nPos++], subject: drawn.subject, w };
        }
      }
      if (pPos >= base.pdeck.length) pPos = 0; // list exhausted: start over
      return { k: "p", i: base.pdeck[pPos++], subject: null, w };
    });
    return {
      mode: "duel",
      r,
      phase: "writing",
      m: 0,
      prompts,
      pdeck: base.pdeck,
      ndeck: base.ndeck,
      pPos,
      nPos,
      bag,
      lastSubject,
      result: null,
      startedAt: Date.now(),
    };
  }

  function duelPromptText(room, j) {
    const p = room.round.prompts[j];
    return p ? itemText(room, p, p.subject) : "";
  }

  // my prompts this round that I still have to answer
  function myOpenPrompts(room, playerId) {
    const r = room.round.r;
    return room.round.prompts
      .map((p, j) => ({ p, j }))
      .filter(({ p, j }) => p.w.includes(playerId) && !(room.responses[duelAnswerKey(r, j)] || {})[playerId]);
  }

  function duelVoters(room, j) {
    const p = room.round.prompts[j];
    return Object.keys(room.players).filter((id) => !p.w.includes(id));
  }

  // go to matchup m (or later): voting if both wrote something, straight
  // to the reveal if only one did, skipped if neither; scores at the end
  function duelGoTo(room, helpers, m) {
    const r = room.round.r;
    for (let j = m; j < room.round.prompts.length; j++) {
      const answers = room.responses[duelAnswerKey(r, j)] || {};
      const n = room.round.prompts[j].w.filter((id) => answers[id]).length;
      if (n === 0) continue;
      if (n === 1) {
        helpers.nextStep({ round: { ...room.round, m: j, phase: "reveal", result: { counts: {}, sweep: null, walkover: true } } });
      } else {
        helpers.nextStep({ round: { ...room.round, m: j, phase: "voting", result: null, startedAt: Date.now() } });
      }
      return helpers.rerender();
    }
    helpers.nextStep({ round: { ...room.round, phase: "scores", result: null } });
    helpers.rerender();
  }

  function duelReveal(room, helpers) {
    const { r, m } = room.round;
    const p = room.round.prompts[m];
    const counts = tally(room.responses[duelVoteKey(r, m)]);
    const voters = duelVoters(room, m);
    const awards = {};
    p.w.forEach((id) => {
      if (counts[id]) awards[id] = counts[id] * VOTE_POINTS * r;
    });
    // a sweep needs 3+ voters: with 4 players (2 voters) it's too easy
    let sweep = null;
    if (voters.length >= 3) {
      const hit = p.w.find((id) => (counts[id] || 0) >= voters.length);
      if (hit) {
        sweep = hit;
        awards[hit] = (awards[hit] || 0) + SWEEP_BONUS * r;
      }
    }
    helpers.awardPoints(awards);
    helpers.nextStep({ round: { ...room.round, phase: "reveal", result: { counts, sweep, walkover: false } } });
    helpers.rerender();
  }

  function duelKicker(room) {
    const rr = room.round;
    const k = document.createElement("p");
    k.className = "center-note";
    k.style.padding = "0";
    let text = t("common.round") + " " + rr.r + " / " + DUEL_ROUNDS;
    if (rr.phase === "voting" || rr.phase === "reveal") {
      text += " · " + t("games.madlibs.matchup").replace("{m}", rr.m + 1).replace("{n}", rr.prompts.length);
    }
    k.textContent = text;
    return k;
  }

  function renderDuelHost(container, room, helpers) {
    const rr = room.round;
    container.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "mustard";
    stage.appendChild(duelKicker(room));
    const tn = tierNote(rr.r);
    if (tn) stage.appendChild(tn);
    container.appendChild(stage);

    if (rr.phase === "writing") {
      const title = document.createElement("div");
      title.className = "prompt";
      title.textContent = t("games.madlibs.duelWriting");
      stage.appendChild(title);
      let need = 0;
      let done = 0;
      rr.prompts.forEach((p, j) => {
        const answers = room.responses[duelAnswerKey(rr.r, j)] || {};
        p.w.forEach((id) => {
          if (!room.players[id]) return;
          need++;
          if (answers[id]) done++;
        });
      });
      container.appendChild(waitNote(`${done} / ${need} answered`));
      const startVoting = () => duelGoTo(room, helpers, 0);
      // two prompts each (under 7 players) get twice the writing time
      const perPlayer = Object.keys(room.players).length < 7 ? 2 : 1;
      const secs = room.settings.timerSeconds ? room.settings.timerSeconds * perPlayer : null;
      renderTimerBar(container, rr.startedAt, secs, startVoting, "skier");
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.textContent = t("common.startVoting");
      btn.onclick = startVoting;
      btn.dataset.auto = "collect";
      if (need > 0 && done >= need) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    if (rr.phase === "scores") {
      const title = document.createElement("div");
      title.className = "prompt";
      title.textContent = t("games.madlibs.roundScores").replace("{r}", rr.r);
      stage.appendChild(title);
      container.appendChild(helpers.scoreboard());
      const isLast = rr.r >= DUEL_ROUNDS;
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1.5rem";
      btn.textContent = isLast ? t("common.playAgain") : t("common.nextRound");
      if (!isLast) btn.dataset.auto = "next";
      btn.onclick = () => {
        if (isLast) helpers.endGame();
        else helpers.nextStep({ round: duelRound(room, rr, rr.r + 1) });
        helpers.rerender();
      };
      container.appendChild(btn);
      return;
    }

    const j = rr.m;
    const p = rr.prompts[j];
    const prompt = duelPromptText(room, j);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.textContent = prompt;
    stage.appendChild(promptEl);
    const answers = room.responses[duelAnswerKey(rr.r, j)] || {};
    const order = shuffledStable(p.w.filter((id) => answers[id]), rr.r * 100 + j);

    if (rr.phase === "voting") {
      const voters = duelVoters(room, j);
      const votes = room.responses[duelVoteKey(rr.r, j)] || {};
      const voted = voters.filter((id) => votes[id]).length;
      container.appendChild(waitNote(`${voted} / ${voters.length} voted`));
      const reveal = () => duelReveal(room, helpers);
      renderTimerBar(container, rr.startedAt, room.settings.timerSeconds, reveal, "skier");
      const list = document.createElement("div");
      list.className = "stack duel-pair";
      order.forEach((id, k) => {
        const card = document.createElement("div");
        card.className = "answer-card";
        card.textContent = (k ? "B · " : "A · ") + fillBlank(prompt, answers[id].value);
        list.appendChild(card);
      });
      container.appendChild(list);
      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("common.revealResults");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      if (voters.length === 0 || voted >= voters.length) btn.dataset.ready = "1";
      container.appendChild(btn);
      return;
    }

    // reveal
    stage.appendChild(confettiBurst());
    const res = rr.result || { counts: {} };
    const counts = res.counts || {};
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const maxVotes = Math.max(0, ...Object.values(counts));
    const list = document.createElement("div");
    list.className = "stack duel-pair";
    order.forEach((id) => {
      const n = counts[id] || 0;
      const card = resultCard(room, {
        text: fillBlank(prompt, answers[id].value),
        pid: id,
        votes: n,
        points: n * VOTE_POINTS * rr.r + (res.sweep === id ? SWEEP_BONUS * rr.r : 0),
        win: n === maxVotes && maxVotes > 0,
        sweep: res.sweep === id,
        sweepPoints: SWEEP_BONUS * rr.r,
        reactKey: duelAnswerKey(rr.r, j),
      });
      if (total) {
        const pct = document.createElement("div");
        pct.className = "duel-pct";
        pct.textContent = Math.round((100 * n) / total) + "%";
        card.appendChild(pct);
      }
      list.appendChild(card);
    });
    if (res.walkover) {
      const missing = p.w.find((id) => !answers[id]);
      const who = room.players[missing] ? room.players[missing].name : "?";
      list.appendChild(waitNote(t("games.madlibs.noAnswer").replace("{name}", who)));
    } else if (total && counts[order[0]] === counts[order[1]]) {
      list.appendChild(waitNote(t("games.madlibs.tie")));
    }
    container.appendChild(list);
    const btn = document.createElement("button");
    btn.className = "btn full";
    btn.style.marginTop = "1.5rem";
    btn.textContent = t("common.next");
    btn.dataset.auto = "next";
    btn.onclick = () => duelGoTo(room, helpers, j + 1);
    container.appendChild(btn);
  }

  function renderDuelPlayer(container, room, playerId, helpers) {
    const rr = room.round;
    container.innerHTML = "";
    container.appendChild(duelKicker(room));
    const tn = tierNote(rr.r);
    if (tn) container.appendChild(tn);

    if (rr.phase === "writing") {
      const mine = rr.prompts.filter((p) => p.w.includes(playerId)).length;
      const open = myOpenPrompts(room, playerId);
      if (!mine) {
        container.appendChild(waitNote(t("games.madlibs.duelSitOut")));
        return;
      }
      if (!open.length) {
        container.appendChild(waitNote(t("games.madlibs.duelAllDone")));
        return;
      }
      const { j } = open[0];
      const head = document.createElement("p");
      head.className = "center-note";
      head.textContent = t("games.madlibs.promptOf").replace("{a}", mine - open.length + 1).replace("{b}", mine);
      container.appendChild(head);
      const promptEl = document.createElement("div");
      promptEl.className = "prompt";
      promptEl.style.fontSize = "1.15rem";
      promptEl.textContent = duelPromptText(room, j);
      container.appendChild(promptEl);
      answerInput(container, answerHint(room.settings, rr.prompts[j]), (val) => helpers.submit(duelAnswerKey(rr.r, j), val));
      return;
    }

    if (rr.phase === "scores") {
      const h = document.createElement("h2");
      h.textContent = t("games.madlibs.roundScores").replace("{r}", rr.r);
      container.appendChild(h);
      container.appendChild(renderScoreboard(room));
      return;
    }

    const j = rr.m;
    const p = rr.prompts[j];
    const prompt = duelPromptText(room, j);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.15rem";
    promptEl.textContent = prompt;
    container.appendChild(promptEl);

    if (rr.phase === "voting") {
      if (p.w.includes(playerId)) {
        container.appendChild(waitNote(t("games.madlibs.duelYoureIn")));
        return;
      }
      if ((room.responses[duelVoteKey(rr.r, j)] || {})[playerId]) {
        container.appendChild(waitNote(t("games.madlibs.voteLocked")));
        return;
      }
      container.appendChild(waitNote(t("games.madlibs.votePrompt")));
      renderTimerBar(container, rr.startedAt, room.settings.timerSeconds, undefined, "skier");
      const answers = room.responses[duelAnswerKey(rr.r, j)] || {};
      const list = document.createElement("div");
      list.className = "stack";
      shuffledStable(p.w.filter((id) => answers[id]), rr.r * 100 + j).forEach((id, k) => {
        const b = document.createElement("button");
        b.className = "option-btn";
        b.textContent = (k ? "B · " : "A · ") + fillBlank(prompt, answers[id].value);
        b.onclick = () => helpers.submit(duelVoteKey(rr.r, j), id);
        list.appendChild(b);
      });
      container.appendChild(list);
    }
    // reveal: results are added below by app.js (revealMirror)
  }

  // =====================================================================
  // shared entry points
  // =====================================================================
  function hostStart(code) {
    const room = Store.getRoom(code);
    const s = room.settings;
    const players = Object.keys(room.players).length;
    if (s.madlibsDuel && players >= DUEL_MIN) {
      const base = {
        pdeck: shuffled(range(baseList(s).length)),
        ndeck: shuffled(range(roastList(s).length)),
        pPos: 0,
        nPos: 0,
        bag: shuffled(Object.keys(room.players)),
        lastSubject: null,
      };
      Store.patchRoom(code, { gameType: "madlibs", phase: "playing", round: duelRound(room, base, 1) });
      return;
    }
    const deck = classicDeck(s);
    Store.patchRoom(code, {
      gameType: "madlibs",
      phase: "playing",
      round: { ...classicItemRound(room, deck, 0, shuffled(Object.keys(room.players)), null), phase: "writing", startedAt: Date.now() },
    });
  }

  const isDuel = (room) => room.round && room.round.mode === "duel";

  function renderHost(container, room, helpers) {
    return isDuel(room) ? renderDuelHost(container, room, helpers) : renderClassicHost(container, room, helpers);
  }
  function renderPlayer(container, room, playerId, helpers) {
    return isDuel(room) ? renderDuelPlayer(container, room, playerId, helpers) : renderClassicPlayer(container, room, playerId, helpers);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    if (isDuel(room)) {
      if (r.phase === "writing") return Object.keys(room.players).filter((id) => myOpenPrompts(room, id).length);
      if (r.phase === "voting") return missing(duelVoteKey(r.r, r.m), duelVoters(room, r.m));
      return [];
    }
    if (r.phase === "writing") return missing(answerKey(r.promptIndex), writersOf(room));
    if (r.phase === "voting") {
      const answerIds = Object.keys(room.responses[answerKey(r.promptIndex)] || {});
      return missing(voteKey(r.promptIndex), Object.keys(room.players).filter((id) => answerIds.some((a) => a !== id)));
    }
    return [];
  }

  Games.madlibs = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "madlibs",
    meta: () => ({
      title: t("games.madlibs.title"),
      subtitle: t("games.madlibs.subtitle"),
      difficulty: t("games.madlibs.difficulty"),
      markerColor: "mustard",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
    // for tests
    _internals: { duelPairs, drawSubject, classicDeck, isRoastSlot },
  };
})();
