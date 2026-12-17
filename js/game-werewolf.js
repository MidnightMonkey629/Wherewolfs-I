/*
 * The Werewolves of Miller's Hollow - Best Of (2017), all 28 cards.
 *
 * Roles live in data/werewolf-roles-en.json (name, team, max copies,
 * balance weight, texts). One player is the moderator (picked on the
 * rules screen, gets no card); everyone else is dealt one card.
 *
 * Flow:
 *   rules screen (host)  - pick moderator, pick cards (count must equal
 *                          players - moderator), optional balanced auto-pick
 *   round.phase "confirm" (host) - composition + balance verdict; must be
 *                          accepted (or re-rolled / changed) before dealing
 *   round.phase "playing" - players flip their own card; moderator runs
 *                          nights/days from their phone; eliminations are
 *                          marked by the player (or the moderator)
 *   round.phase "over"    - winner + every card revealed
 *
 * round = {
 *   phase, gameNo, moderatorId, composition {roleId: count},
 *   assignments {playerId: roleId}, cycle {kind: "night"|"day", number},
 *   lovers [a, b] | null, wildModel, hound "village"|"wolf"|null,
 *   infected, charmed [ids], witchHeal, witchPoison, foxLost,
 *   elderHit, sheriff, winner (frozen when the moderator ends the game)
 * }
 * Eliminations live in responses["ww_<gameNo>_dead"][playerId] =
 *   { value: { cycle, by } } (value null = revived), so a player marking
 * themselves out never overwrites the moderator's round edits.
 *
 * The win check (computeWinner) is a pure function of round + deaths, so
 * every screen derives the same answer without anyone having to write it.
 */

(function () {
  let ROLES = [];
  let ROLE = {};
  trackLoad(fetch("data/werewolf-roles-en.json")
    .then(jsonOrThrow)
    .then((data) => {
      ROLES = data;
      data.forEach((r) => (ROLE[r.id] = r));
    }));

  const WOLF_ROLES = ["werewolf", "infected_father", "big_bad_wolf"];
  const TEAM_ORDER = ["wolves", "village", "ambiguous", "loner"];

  // ---------- strings ----------
  function T(key, fallback) {
    const path = "games.werewolf." + key;
    const v = t(path);
    return v === path ? fallback : v;
  }
  function fmt(str, vars) {
    return str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }

  // ---------- generic helpers ----------
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function deadKey(round) {
    return "ww_" + round.gameNo + "_dead";
  }
  function deadMap(room) {
    const raw = (room.responses && room.responses[deadKey(room.round)]) || {};
    const out = {};
    Object.entries(raw).forEach(([pid, r]) => {
      if (r && r.value) out[pid] = r.value;
    });
    return out;
  }
  function nameOf(room, pid) {
    return (room.players[pid] && room.players[pid].name) || "?";
  }
  function cycleLabel(c) {
    if (!c) return "";
    return (c.kind === "night" ? T("label.night", "Night") : T("label.day", "Day")) + " " + c.number;
  }
  function compTotal(comp) {
    return Object.values(comp || {}).reduce((a, b) => a + (b || 0), 0);
  }
  function cardPlayerIds(room) {
    if (room.round && room.round.assignments) return Object.keys(room.round.assignments);
    const mod = room.round ? room.round.moderatorId : room.settings.wwModerator;
    return Object.values(room.players)
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((p) => p.id)
      .filter((id) => id !== mod);
  }
  function patchRound(code, partial) {
    const room = Store.getRoom(code);
    if (!room || !room.round) return;
    Store.patchRoom(code, { round: { ...room.round, ...partial } });
  }
  function setDead(code, round, pid, value) {
    Store.submitResponse(code, deadKey(round), pid, value);
  }

  // ---------- balance ----------
  function wolfCards(comp) {
    return (comp.werewolf || 0) + (comp.infected_father || 0) + (comp.big_bad_wolf || 0) + (comp.white_werewolf || 0);
  }

  // verdict: "balanced" | "village" (leans village) | "wolves" (leans wolves)
  //          | "unbalanced" (can't be accepted) | "invalid" (wrong count etc.)
  function balanceInfo(comp, n) {
    const reasons = [];
    const total = compTotal(comp);
    let score = 0;
    Object.entries(comp).forEach(([id, c]) => {
      if (ROLE[id]) score += ROLE[id].weight * c;
    });
    const wolves = wolfCards(comp);
    if (total !== n) {
      reasons.push(fmt(T("bal.count", "Pick exactly {n} cards (now {total})."), { n, total }));
      return { verdict: "invalid", score, wolves, reasons };
    }
    if ((comp.sister || 0) === 1) {
      reasons.push(T("bal.sisters", "Sisters only come as a pair."));
      return { verdict: "invalid", score, wolves, reasons };
    }
    const maxWolves = Math.max(1, Math.floor(n / 3));
    if (wolves === 0) reasons.push(T("bal.noWolves", "There are no werewolves in the game."));
    if (wolves > maxWolves)
      reasons.push(fmt(T("bal.tooManyWolves", "{w} wolf cards is too many for {n} players (max {max})."), { w: wolves, n, max: maxWolves }));
    if (reasons.length || score < -10 || score > 12) {
      if (!reasons.length)
        reasons.push(score < -10 ? T("bal.farWolves", "The wolves are far too strong.") : T("bal.farVillage", "The village is far too strong."));
      return { verdict: "unbalanced", score, wolves, reasons };
    }
    if (score < -4) return { verdict: "wolves", score, wolves, reasons: [T("bal.leanWolves", "Playable, but the wolves have the edge.")] };
    if (score > 6) return { verdict: "village", score, wolves, reasons: [T("bal.leanVillage", "Playable, but the village has the edge.")] };
    return { verdict: "balanced", score, wolves, reasons: [T("bal.ok", "Nicely balanced.")] };
  }

  function generateBalanced(n) {
    const wolfTarget = Math.max(1, Math.min(5, Math.floor(n / 3), Math.round(n / 4)));
    const specialPool = [
      "fortune_teller", "witch", "hunter", "cupid", "sister", "little_girl", "fox",
      "knight", "elder", "bear_tamer", "wild_child", "wolf_hound", "piper", "angel", "white_werewolf",
    ];
    let best = null;
    for (let attempt = 0; attempt < 3000; attempt++) {
      const comp = {};
      const add = (id, c) => (comp[id] = (comp[id] || 0) + (c || 1));
      // wolves: always at least one plain werewolf
      add("werewolf");
      shuffle(["werewolf", "werewolf", "infected_father", "big_bad_wolf"])
        .slice(0, wolfTarget - 1)
        .forEach((id) => add(id));
      let left = n - wolfTarget;
      // the Fortune Teller is nearly always in a good game
      if (left >= 3 && (n >= 20 || Math.random() < 0.9)) {
        add("fortune_teller");
        left--;
      }
      const minSpecials = Math.max(0, left - 7); // villagers max 7
      const wantSpecials = Math.min(left, minSpecials + Math.floor(Math.random() * (left - minSpecials + 1)));
      let used = 0;
      let loners = 0;
      for (const id of shuffle(specialPool)) {
        if (used >= wantSpecials) break;
        if (comp[id]) continue;
        const isLoner = ROLE[id] && ROLE[id].team === "loner";
        const lonerCap = n >= 24 ? 3 : n >= 16 ? 2 : n >= 8 ? 1 : 0;
        if (isLoner && loners >= lonerCap) continue;
        if (id === "sister") {
          if (wantSpecials - used < 2) continue;
          add("sister", 2);
          used += 2;
        } else {
          add(id);
          used++;
        }
        if (isLoner) loners++;
      }
      const villagers = left - used;
      if (villagers > 7) continue;
      if (villagers > 0) add("villager", villagers);
      const info = balanceInfo(comp, n);
      if (info.verdict === "balanced") return comp;
      if (info.verdict !== "unbalanced" && info.verdict !== "invalid") {
        const dist = Math.abs(info.score - 1);
        if (!best || dist < best.dist) best = { comp, dist };
      }
    }
    return best ? best.comp : { werewolf: 1, villager: Math.max(0, n - 1) };
  }

  // ---------- teams & win check ----------
  function effectiveTeam(round, pid, dead) {
    const role = round.assignments[pid];
    if (role === "white_werewolf") return "white";
    if (round.infected === pid) return "wolf";
    if (role === "piper") return "piper";
    if (WOLF_ROLES.includes(role)) return "wolf";
    if (role === "wolf_hound") return round.hound === "wolf" ? "wolf" : "village";
    if (role === "wild_child") return round.wildModel && dead[round.wildModel] ? "wolf" : "village";
    return "village";
  }
  const isWolfish = (team) => team === "wolf" || team === "white";
  // the Lovers only count once both are chosen (and different people)
  function loversPair(r) {
    const l = r.lovers;
    return l && l[0] && l[1] && l[0] !== l[1] ? l : null;
  }

  // Returns { team, ids, reason } when the game is decided, else
  // { team: null, summary } describing why it goes on.
  function computeWinner(room) {
    const r = room.round;
    const dead = deadMap(room);
    const all = Object.keys(r.assignments || {});
    const alive = all.filter((p) => !dead[p]);
    const team = {};
    all.forEach((p) => (team[p] = effectiveTeam(r, p, dead)));

    const angel = all.find((p) => r.assignments[p] === "angel");
    if (angel && dead[angel] && dead[angel].cycle && dead[angel].cycle.kind === "day" && dead[angel].cycle.number === 0)
      return { team: "angel", ids: [angel], reason: T("win.angel", "The Angel was eliminated on Day 0 and wins alone!") };
    if (!alive.length) return { team: "none", ids: [], reason: T("win.none", "Nobody survived. Miller's Hollow is a ghost town.") };

    if (loversPair(r)) {
      const [a, b] = loversPair(r);
      const mixed = isWolfish(team[a]) !== isWolfish(team[b]);
      if (mixed && alive.length === 2 && alive.includes(a) && alive.includes(b))
        return { team: "lovers", ids: [a, b], reason: T("win.lovers", "Love conquers all: the Lovers are the last two standing!") };
    }
    const piper = alive.find((p) => team[p] === "piper");
    if (piper && alive.every((p) => p === piper || (r.charmed || []).includes(p)))
      return { team: "piper", ids: [piper], reason: T("win.piper", "Everyone left is charmed. The Piper wins!") };
    if (alive.length === 1 && team[alive[0]] === "white")
      return { team: "white", ids: alive, reason: T("win.white", "The White Werewolf is the last one standing!") };

    const count = { wolf: 0, white: 0, piper: 0, village: 0 };
    alive.forEach((p) => count[team[p]]++);
    if (!count.wolf && !count.white && !count.piper)
      return { team: "village", ids: all.filter((p) => team[p] === "village"), reason: T("win.village", "Every threat is gone. The village wins!") };
    if (!count.village && !count.white && !count.piper && count.wolf)
      return { team: "wolves", ids: all.filter((p) => team[p] === "wolf"), reason: T("win.wolves", "The wolves have taken Miller's Hollow!") };

    const parts = [
      fmt(T("sum.wolves", "{n} wolf side"), { n: count.wolf }),
      fmt(T("sum.village", "{n} village side"), { n: count.village }),
    ];
    if (count.white) parts.push(T("sum.white", "White Werewolf alive"));
    if (count.piper) parts.push(T("sum.piper", "Piper alive"));
    return { team: null, summary: parts.join(" · ") };
  }

  // ---------- seating (clockwise) ----------
  function seatOrder(r) {
    const ids = Object.keys(r.assignments || {});
    const order = (r.seating || []).filter((id) => ids.includes(id));
    ids.forEach((id) => {
      if (!order.includes(id)) order.push(id);
    });
    return order;
  }
  // Seen from above with everyone facing the middle, going clockwise
  // means moving to your left, so "left" = next in the clockwise list.
  function aliveNeighbours(r, pid, dead) {
    const circle = seatOrder(r).filter((p) => !dead[p] || p === pid);
    const i = circle.indexOf(pid);
    if (i < 0 || circle.length < 2) return { left: null, right: null };
    const left = circle[(i + 1) % circle.length];
    const right = circle[(i - 1 + circle.length) % circle.length];
    return { left: left === pid ? null : left, right: right === pid ? null : right };
  }
  function holderOf(r, role) {
    return Object.keys(r.assignments).find((p) => r.assignments[p] === role) || null;
  }
  function bearGrowls(r, dead) {
    const bt = holderOf(r, "bear_tamer");
    if (!bt || dead[bt]) return false;
    if (r.infected === bt) return true;
    const { left, right } = aliveNeighbours(r, bt, dead);
    return [left, right].some((p) => p && isWolfish(effectiveTeam(r, p, dead)));
  }
  function foxGroup(r, target, dead) {
    const { left, right } = aliveNeighbours(r, target, dead);
    return [right, target, left].filter((p, i, a) => p && a.indexOf(p) === i);
  }
  function foxFindsWolf(r, target, dead) {
    return foxGroup(r, target, dead).some((p) => isWolfish(effectiveTeam(r, p, dead)));
  }
  function knightVictim(r, dead) {
    const k = holderOf(r, "knight");
    if (!k) return null;
    const order = seatOrder(r);
    const i = order.indexOf(k);
    for (let step = 1; step < order.length; step++) {
      const p = order[(i + step) % order.length];
      if (!dead[p] && isWolfish(effectiveTeam(r, p, dead))) return p;
    }
    return null;
  }

  // ---------- phone night actions ----------
  function actKey(r, role) {
    return "ww_" + r.gameNo + "_act_" + r.cycle.number + "_" + role;
  }
  function actions(room, role) {
    const raw = (room.responses && room.responses[actKey(room.round, role)]) || {};
    const out = {};
    Object.entries(raw).forEach(([pid, v]) => (out[pid] = v.value));
    return out;
  }
  function isActor(r, pid, role, dead) {
    if (dead[pid]) return false;
    if (role === "werewolf") return isWolfish(effectiveTeam(r, pid, dead));
    return r.assignments[pid] === role;
  }
  function tonightVictim(r) {
    return r.nightVictim && r.nightVictim.night === r.cycle.number ? r.nightVictim.pid : null;
  }

  // ---------- phone day vote ----------
  function voteKey(r) {
    return "ww_" + r.gameNo + "_vote_" + r.vote.id;
  }
  function voteState(room) {
    const r = room.round;
    if (!r.vote || !sameCycle(r.vote.cycle, r.cycle)) return null;
    const dead = deadMap(room);
    const raw = (room.responses && room.responses[voteKey(r)]) || {};
    const tieRaw = (room.responses && room.responses[voteKey(r) + "_tie"]) || {};
    const voters = Object.keys(r.assignments).filter((p) => !dead[p]);
    const ballots = {};
    Object.entries(raw).forEach(([pid, v]) => {
      if (voters.includes(pid) && v.value) ballots[pid] = v.value;
    });
    const tally = {};
    const by = {};
    Object.entries(ballots).forEach(([voter, target]) => {
      const w = r.sheriff === voter ? 2 : 1;
      tally[target] = (tally[target] || 0) + w;
      (by[target] = by[target] || []).push(voter);
    });
    const max = Math.max(0, ...Object.values(tally));
    const top = Object.keys(tally).filter((p) => tally[p] === max && max > 0);
    let result = top.length === 1 ? top[0] : null;
    const sheriffAlive = r.sheriff && !dead[r.sheriff];
    const tieChoice = sheriffAlive && tieRaw[r.sheriff] && tieRaw[r.sheriff].value;
    if (!result && top.length > 1 && tieChoice && top.includes(tieChoice)) result = tieChoice;
    return { vote: r.vote, voters, ballots, tally, by, top, result, sheriffAlive, needsTie: !r.vote.open && top.length > 1 && !result };
  }
  function sameCycle(a, b) {
    return a && b && a.kind === b.kind && a.number === b.number;
  }

  // ---------- visuals ----------
  const TEAM_ICON = {
    wolves:
      '<svg viewBox="0 0 64 64"><polygon points="10,8 24,22 40,22 54,8 50,34 42,50 32,56 22,50 14,34" fill="currentColor"/>' +
      '<polygon points="22,32 28,36 22,38" fill="var(--night)"/><polygon points="42,32 36,36 42,38" fill="var(--night)"/>' +
      '<polygon points="28,46 36,46 32,50" fill="var(--night)"/></svg>',
    village:
      '<svg viewBox="0 0 64 64"><polygon points="32,8 56,28 50,28 50,54 14,54 14,28 8,28" fill="currentColor"/>' +
      '<rect x="27" y="38" width="10" height="16" fill="var(--night)"/><rect x="18" y="32" width="7" height="7" fill="var(--night)"/></svg>',
    ambiguous:
      '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="22" fill="currentColor"/>' +
      '<circle cx="42" cy="26" r="20" fill="var(--night)"/></svg>',
    loner:
      '<svg viewBox="0 0 64 64"><polygon points="32,6 39,25 59,25 43,37 49,57 32,45 15,57 21,37 5,25 25,25" fill="currentColor"/></svg>',
  };
  const BACK_ICON =
    '<svg viewBox="0 0 64 64"><path d="M38 6 A26 26 0 1 0 58 42 A20 20 0 1 1 38 6 Z" fill="currentColor"/>' +
    '<polygon points="4,60 18,40 26,50 36,34 48,48 60,60" fill="currentColor" opacity="0.8"/></svg>';

  function teamLabel(team) {
    return T("team." + team, { wolves: "Werewolves", village: "Villagers", ambiguous: "Ambiguous", loner: "Loner" }[team] || team);
  }

  function roleFace(roleId, opts) {
    const role = ROLE[roleId];
    const face = el("div", { class: "ww-face ww-front", "data-team": role ? role.team : "village" }, []);
    face.appendChild(el("div", { class: "ww-team" }, [role ? teamLabel(role.team) : ""]));
    face.appendChild(el("div", { class: "ww-icon", html: TEAM_ICON[role ? role.team : "village"] }, []));
    face.appendChild(el("div", { class: "ww-role-name" }, [role ? role.name : roleId]));
    if (role && !(opts && opts.compact)) {
      face.appendChild(el("p", { class: "ww-short" }, [role.short]));
      face.appendChild(el("p", { class: "ww-detail" }, [role.ability]));
      face.appendChild(el("p", { class: "ww-detail ww-win" }, [T("winLabel", "Goal: ") + role.win]));
    }
    return face;
  }

  function miniCard(roleId) {
    const role = ROLE[roleId];
    return el("div", { class: "ww-mini", "data-team": role ? role.team : "village" }, [
      el("span", { class: "ww-mini-icon", html: TEAM_ICON[role ? role.team : "village"] }, []),
      el("span", {}, [role ? role.name : roleId]),
    ]);
  }

  // ---------- rules screen ----------
  function btn(label, onclick, cls, disabled) {
    const b = el("button", { class: "btn" + (cls ? " " + cls : ""), onclick }, [label]);
    if (disabled) b.disabled = true;
    return b;
  }

  function balanceCard(comp, n) {
    const info = balanceInfo(comp, n);
    const box = el("div", { class: "card ww-balance", "data-verdict": info.verdict }, []);
    const pct = Math.max(0, Math.min(100, 50 + info.score * 3));
    box.appendChild(
      el("div", { class: "ww-balance-head" }, [
        el("span", { class: "field-label" }, [T("bal.title", "Balance")]),
        el("strong", {}, [T("bal.verdict." + info.verdict, { balanced: "Balanced", village: "Leans village", wolves: "Leans wolves", unbalanced: "Not balanced", invalid: "Not ready" }[info.verdict])]),
      ])
    );
    const meter = el("div", { class: "ww-meter" }, [
      el("span", { class: "ww-meter-label" }, [T("bal.wolfSide", "Wolves")]),
      el("div", { class: "ww-meter-track" }, [el("div", { class: "ww-meter-mark", style: "left:" + pct + "%" }, [])]),
      el("span", { class: "ww-meter-label" }, [T("bal.villageSide", "Village")]),
    ]);
    box.appendChild(meter);
    info.reasons.forEach((r) => box.appendChild(el("p", { class: "ww-note" }, [r])));
    return { box, info };
  }

  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    const identity = getIdentity();
    const room = identity && Store.getRoom(identity.code);
    if (!room) return;
    const players = Object.values(room.players).sort((a, b) => a.joinedAt - b.joinedAt);
    if (settings.wwModerator && !room.players[settings.wwModerator]) settings.wwModerator = null;
    const comp = { ...(settings.wwRoles || {}) };
    settings.wwRoles = comp;
    const n = Math.max(0, players.length - 1);

    // moderator
    const modCard = el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
      el("div", { class: "field-label" }, [T("rules.moderatorLabel", "Who is the moderator? (tap a name)")]),
    ]);
    const chips = el("div", { class: "ww-chip-row" }, []);
    if (!players.length) chips.appendChild(el("p", { class: "ww-note" }, [T("rules.noPlayers", "Nobody has joined yet.")]));
    players.forEach((p) => {
      chips.appendChild(
        btn(p.name, () => {
          settings.wwModerator = p.id;
          rerender();
        }, settings.wwModerator === p.id ? "" : "secondary")
      );
    });
    modCard.appendChild(chips);
    modCard.appendChild(
      el("p", { class: "ww-note" }, [
        settings.wwModerator
          ? fmt(T("rules.moderatorPicked", "{name} runs the game and gets no card."), { name: nameOf(room, settings.wwModerator) })
          : T("rules.moderatorNone", "The moderator sees every card and runs the nights and days."),
      ])
    );
    container.appendChild(modCard);

    if (n < 4) {
      container.appendChild(
        el("div", { class: "card ww-warn" }, [T("rules.tooFew", "You need at least 5 people (4 players + the moderator). The game is at its best with 8 or more.")])
      );
    }

    // card picker
    const total = compTotal(comp);
    const pick = el("div", { class: "card", style: "margin-bottom:0.75rem;" }, []);
    pick.appendChild(
      el("div", { class: "ww-pick-head" }, [
        el("div", { class: "field-label" }, [T("rules.cardsLabel", "Cards in play")]),
        el("strong", { class: total === n ? "ww-ok" : "ww-off" }, [total + " / " + n]),
      ])
    );
    pick.appendChild(
      el("div", { class: "ww-chip-row" }, [
        btn(T("rules.autoBalanced", "Balanced auto-pick"), () => {
          if (n < 1) return;
          settings.wwRoles = generateBalanced(n);
          rerender();
        }, "", n < 4),
        btn(T("rules.clear", "Clear"), () => {
          settings.wwRoles = {};
          rerender();
        }, "secondary"),
      ])
    );
    TEAM_ORDER.forEach((team) => {
      pick.appendChild(el("div", { class: "ww-team-head", "data-team": team }, [teamLabel(team)]));
      ROLES.filter((r) => r.team === team).forEach((role) => {
        const c = comp[role.id] || 0;
        const step = role.pair ? 2 : 1;
        const row = el("div", { class: "ww-pick-row" + (c ? " on" : "") }, [
          el("div", { class: "ww-pick-text" }, [
            el("strong", {}, [role.name + (role.max > 1 ? " (max " + role.max + ")" : "")]),
            el("span", {}, [role.short]),
          ]),
          el("div", { class: "ww-stepper" }, [
            btn("−", () => {
              comp[role.id] = Math.max(0, c - step);
              if (!comp[role.id]) delete comp[role.id];
              rerender();
            }, "secondary", c === 0),
            el("span", { class: "ww-count" }, [String(c)]),
            btn("+", () => {
              comp[role.id] = Math.min(role.max, c + step);
              rerender();
            }, "secondary", c + step > role.max || total + step > n),
          ]),
        ]);
        pick.appendChild(row);
      });
    });
    container.appendChild(balanceCard(comp, n).box);
    container.appendChild(pick);
    // seating order (clockwise), used for the Fox, Bear Tamer and Knight
    const seated = players.map((p) => p.id).filter((id) => id !== settings.wwModerator);
    const seating = (settings.wwSeating || []).filter((id) => seated.includes(id));
    seated.forEach((id) => {
      if (!seating.includes(id)) seating.push(id);
    });
    settings.wwSeating = seating;
    const seatCard = el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
      el("div", { class: "field-label" }, [T("rules.seatingLabel", "Seating order (go round the circle clockwise)")]),
      el("p", { class: "ww-note" }, [T("rules.seatingHint", "Put the players in the order they sit. The game then works out the Fox's answer, the Bear Tamer's growl and the Knight's victim by itself.")]),
    ]);
    const seatList = el("ol", { class: "ww-seats" }, []);
    seating.forEach((id, i) => {
      const move = (d) => {
        const j = i + d;
        if (j < 0 || j >= seating.length) return;
        [seating[i], seating[j]] = [seating[j], seating[i]];
        settings.wwSeating = seating.slice();
        rerender();
      };
      seatList.appendChild(
        el("li", { class: "ww-seat" }, [
          el("span", {}, [nameOf(room, id)]),
          el("span", { class: "ww-stepper" }, [
            btn("↑", () => move(-1), "secondary", i === 0),
            btn("↓", () => move(1), "secondary", i === seating.length - 1),
          ]),
        ])
      );
    });
    seatCard.appendChild(seatList);
    container.appendChild(seatCard);

    // phone options
    const optRow = (label, hint, key) => {
      const on = !!settings[key];
      const sw = el("div", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", tabindex: "0" }, [el("div", { class: "knob" }, [])]);
      sw.onclick = () => {
        settings[key] = !on;
        rerender();
      };
      return el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
        el("div", { class: "toggle-row" }, [el("span", {}, [label]), sw]),
        el("p", { class: "ww-note" }, [hint]),
      ]);
    };
    container.appendChild(
      optRow(
        T("rules.phoneNight", "Night actions on phones"),
        T("rules.phoneNightHint", "When the moderator wakes a role, that player chooses on their phone instead of pointing. Off = classic pointing."),
        "wwPhoneNight"
      )
    );
    container.appendChild(
      optRow(
        T("rules.phoneVote", "Day vote on phones"),
        T("rules.phoneVoteHint", "Everyone votes on their phone, votes are locked once cast, the Sheriff counts double and breaks ties. Off = vote by hand."),
        "wwPhoneVote"
      )
    );

    container.appendChild(
      el("p", { class: "ww-note" }, [T("rules.startHint", "After Start you'll get one last look at the line-up to accept or re-roll before the cards are dealt.")])
    );
  }

  // ---------- start / confirm ----------
  function hostStart(code) {
    const room = Store.getRoom(code);
    Store.patchRoom(code, {
      gameType: "werewolf",
      phase: "playing",
      round: {
        phase: "confirm",
        gameNo: Date.now(),
        moderatorId: room.settings.wwModerator || null,
        composition: { ...(room.settings.wwRoles || {}) },
        seating: (room.settings.wwSeating || []).slice(),
        phoneNight: !!room.settings.wwPhoneNight,
        phoneVote: !!room.settings.wwPhoneVote,
      },
    });
  }

  function deal(code) {
    const room = Store.getRoom(code);
    const r = room.round;
    const ids = shuffle(cardPlayerIds(room));
    const deck = [];
    Object.entries(r.composition).forEach(([id, c]) => {
      for (let i = 0; i < c; i++) deck.push(id);
    });
    const cards = shuffle(deck);
    const assignments = {};
    ids.forEach((pid, i) => (assignments[pid] = cards[i]));
    const angel = deck.includes("angel");
    Store.patchRoom(code, {
      round: {
        ...r,
        phase: "playing",
        assignments,
        cycle: angel ? { kind: "day", number: 0 } : { kind: "night", number: 1 },
        lovers: null, wildModel: null, hound: null, infected: null, charmed: [],
        witchHeal: false, witchPoison: false, foxLost: false, elderHit: false, sheriff: null,
        seating: (r.seating || []).filter((id) => assignments[id]).concat(ids.filter((id) => !(r.seating || []).includes(id))),
        active: null, nightVictim: null, foxCheck: null, vote: null,
        startedAt: Date.now(),
      },
    });
  }

  function renderConfirm(container, room, helpers) {
    const r = room.round;
    const n = cardPlayerIds(room).length;
    const stage = el("div", { class: "host-stage", "data-accent": "moon" }, [
      el("p", { class: "center-note", style: "padding:0;" }, [T("confirm.kicker", "Line-up check")]),
      el("div", { class: "prompt" }, [T("confirm.title", "Do we accept these roles?")]),
    ]);
    container.appendChild(stage);
    if (!r.moderatorId || !room.players[r.moderatorId]) {
      container.appendChild(el("div", { class: "card ww-warn" }, [T("confirm.noModerator", "No moderator picked yet. Go back and tap a name.")]));
    } else {
      container.appendChild(
        el("p", { class: "center-note" }, [fmt(T("confirm.moderator", "Moderator: {name} · {n} players get a card"), { name: nameOf(room, r.moderatorId), n })])
      );
    }
    const { box, info } = balanceCard(r.composition, n);
    container.appendChild(box);
    const grid = el("div", { class: "ww-grid" }, []);
    TEAM_ORDER.forEach((team) =>
      ROLES.filter((role) => role.team === team && r.composition[role.id]).forEach((role) => {
        const m = miniCard(role.id);
        if (r.composition[role.id] > 1) m.appendChild(el("span", { class: "ww-x" }, ["× " + r.composition[role.id]]));
        grid.appendChild(m);
      })
    );
    container.appendChild(grid);
    const canAccept = r.moderatorId && room.players[r.moderatorId] && info.verdict !== "invalid" && n >= 4;
    const risky = info.verdict === "unbalanced";
    let armed = false;
    const acceptBtn = btn(risky ? T("confirm.acceptRisky", "Accept anyway & deal") : T("confirm.accept", "Accept & deal the cards"), () => {
      if (risky && !armed) {
        armed = true;
        acceptBtn.textContent = T("confirm.acceptSure", "Sure? This can spoil the game. Tap again to deal");
        acceptBtn.classList.add("ww-danger");
        return;
      }
      deal(room.code);
      helpers.rerender();
    }, "full" + (risky ? " ww-warnbtn" : ""), !canAccept);
    const row = el("div", { class: "stack", style: "margin-top:1rem;" }, [
      acceptBtn,
      btn(T("confirm.reroll", "Re-roll a balanced line-up"), () => {
        if (n < 4) return;
        helpers.nextStep({ round: { ...r, composition: generateBalanced(n) } });
        helpers.rerender();
      }, "secondary full", n < 4),
      btn(T("confirm.back", "Back to the card picker"), () => {
        helpers.endGame();
        helpers.rerender();
      }, "ghost full"),
    ]);
    if (risky)
      row.insertBefore(
        el("div", { class: "card ww-warn" }, [T("confirm.warning", "Warning: this line-up is not balanced. One side will probably have a big advantage, which can spoil the game. You can still play it, re-roll a balanced line-up, or change the cards.")]),
        row.firstChild
      );
    container.appendChild(row);
  }

  // ---------- shared (host) board ----------
  function winnerBanner(room, win) {
    const box = el("div", { class: "card ww-winner", "data-team": win.team }, [
      el("div", { class: "ww-winner-title" }, [T("win.title." + win.team, {
        village: "The village wins!", wolves: "The werewolves win!", white: "The White Werewolf wins!",
        piper: "The Piper wins!", lovers: "The Lovers win!", angel: "The Angel wins!", none: "Nobody wins",
      }[win.team])]),
      el("p", {}, [win.reason]),
    ]);
    if (win.ids && win.ids.length)
      box.appendChild(el("p", { class: "ww-note" }, [win.ids.map((id) => nameOf(room, id)).join(", ")]));
    return box;
  }

  function renderBoard(container, room, helpers) {
    const r = room.round;
    const dead = deadMap(room);
    const over = r.phase === "over";
    const win = over ? r.winner : computeWinner(room);
    const isNight = r.cycle.kind === "night";
    const stage = el("div", { class: "host-stage ww-phase", "data-night": isNight ? "1" : "0" }, [
      el("p", { class: "center-note", style: "padding:0;" }, [over ? T("board.over", "Game over") : cycleLabel(r.cycle)]),
      el("div", { class: "prompt" }, [
        over ? "" : isNight ? T("board.nightLine", "Everyone, close your eyes…") : T("board.dayLine", "The village wakes up. Discuss and vote!"),
      ]),
    ]);
    container.appendChild(stage);
    if (over && win) {
      stage.appendChild(confettiBurst());
      container.appendChild(winnerBanner(room, win));
    }
    const vs = !over && r.phoneVote && r.cycle.kind === "day" ? voteState(room) : null;
    if (vs) container.appendChild(el("div", { class: "card" }, [el("div", { class: "field-label" }, [T("vote.boardTitle", "The village votes")]), voteResults(room, vs)]));
    const grid = el("div", { class: "ww-board" }, []);
    Object.keys(r.assignments)
      .sort((a, b) => nameOf(room, a).localeCompare(nameOf(room, b)))
      .forEach((pid) => {
        const isDead = !!dead[pid];
        const tile = el("div", { class: "ww-tile" + (isDead ? " dead" : "") }, [
          el("div", { class: "ww-tile-name" }, [nameOf(room, pid) + (r.sheriff === pid ? " ★" : "")]),
        ]);
        if (isDead || over) tile.appendChild(miniCard(r.assignments[pid]));
        else tile.appendChild(el("div", { class: "ww-tile-back", html: BACK_ICON }, []));
        if (isDead) tile.appendChild(el("div", { class: "ww-tile-when" }, [cycleLabel(dead[pid].cycle)]));
        grid.appendChild(tile);
      });
    container.appendChild(grid);
    container.appendChild(el("div", { class: "field-label", style: "margin-top:1rem;" }, [T("board.inPlay", "Cards in this game")]));
    const comp = el("div", { class: "ww-grid" }, []);
    TEAM_ORDER.forEach((team) =>
      ROLES.filter((role) => role.team === team && r.composition[role.id]).forEach((role) => {
        const m = miniCard(role.id);
        if (r.composition[role.id] > 1) m.appendChild(el("span", { class: "ww-x" }, ["× " + r.composition[role.id]]));
        comp.appendChild(m);
      })
    );
    container.appendChild(comp);
    container.appendChild(
      el("p", { class: "center-note" }, [fmt(T("board.moderatorNote", "{name} is the moderator."), { name: nameOf(room, r.moderatorId) })])
    );
  }

  function renderHost(container, room, helpers) {
    container.innerHTML = "";
    if (!ROLES.length || !room.round) return;
    if (room.round.phase === "confirm") return renderConfirm(container, room, helpers);
    renderBoard(container, room, helpers);
  }

  // ---------- player: the card ----------
  let faceUp = false;
  let faceUpGame = null;

  function personalNotes(room, pid) {
    const r = room.round;
    const dead = deadMap(room);
    const notes = [];
    const role = r.assignments[pid];
    const team = effectiveTeam(r, pid, dead);
    const names = (ids) => ids.map((id) => nameOf(room, id)).join(", ");
    if (isWolfish(team) && role !== "wild_child" || (role === "wild_child" && team === "wolf")) {
      const pack = Object.keys(r.assignments).filter((p) => p !== pid && isWolfish(effectiveTeam(r, p, dead)));
      if (pack.length) notes.push(fmt(T("me.pack", "Your pack: {names}"), { names: names(pack) }));
    }
    if (r.infected === pid) notes.push(T("me.infected", "You have been infected: you are now a Werewolf. Keep your card and hunt with the pack."));
    if (role === "wild_child" && team === "wolf") notes.push(T("me.wildTurned", "Your role model is gone. You have become a Werewolf."));
    if (role === "wild_child" && r.wildModel && team !== "wolf") notes.push(fmt(T("me.model", "Your role model: {name}"), { name: nameOf(room, r.wildModel) }));
    if (role === "wolf_hound" && r.hound) notes.push(r.hound === "wolf" ? T("me.houndWolf", "You chose the wolves.") : T("me.houndVillage", "You chose the village."));
    if (role === "sister") {
      const sis = Object.keys(r.assignments).filter((p) => p !== pid && r.assignments[p] === "sister");
      if (sis.length) notes.push(fmt(T("me.sister", "Your sister: {names}"), { names: names(sis) }));
    }
    if (loversPair(r) && r.lovers.includes(pid)) {
      const other = r.lovers.find((p) => p !== pid);
      notes.push(fmt(T("me.lover", "You are in love with {name}. If one of you dies, so does the other."), { name: nameOf(room, other) }));
    }
    if ((r.charmed || []).includes(pid)) notes.push(T("me.charmed", "You have been charmed by the Piper."));
    if (r.sheriff === pid) notes.push(T("me.sheriff", "You are the Sheriff: your vote counts double and you break ties."));
    return notes;
  }

  // ---------- phone panels: night action + day vote ----------
  const drafts = {};

  function pickList(room, pid, opts) {
    // opts: { key, ids, count, onDone, current, instant }
    const box = el("div", { class: "ww-pick-list" }, []);
    const draft = (drafts[opts.key] = drafts[opts.key] || []);
    const confirm = opts.count > 1 || !opts.instant ? btn(T("act.confirm", "Confirm"), () => {
      if (draft.length !== opts.count) return;
      opts.onDone(opts.count === 1 ? draft[0] : draft.slice());
    }, "full", draft.length !== opts.count) : null;
    opts.ids
      .sort((a, b) => nameOf(room, a).localeCompare(nameOf(room, b)))
      .forEach((id) => {
        const on = opts.instant ? opts.current === id : draft.includes(id);
        const b = btn(nameOf(room, id), () => {
          if (opts.instant) return opts.onDone(id);
          const i = draft.indexOf(id);
          if (i >= 0) draft.splice(i, 1);
          else {
            if (draft.length >= opts.count) draft.shift();
            draft.push(id);
          }
          box.querySelectorAll(".ww-pick-btn").forEach((x) => x.classList.toggle("secondary", !draft.includes(x.dataset.id)));
          if (confirm) confirm.disabled = draft.length !== opts.count;
        }, "ww-pick-btn" + (on ? "" : " secondary"));
        b.dataset.id = id;
        box.appendChild(b);
      });
    if (confirm) box.appendChild(confirm);
    return box;
  }

  function actionPanel(room, pid) {
    const r = room.round;
    if (!r.phoneNight || r.cycle.kind !== "night" || !r.active || r.active.night !== r.cycle.number) return null;
    const dead = deadMap(room);
    const role = r.active.role;
    if (!isActor(r, pid, role, dead)) return null;
    const code = room.code;
    const key = actKey(r, role);
    const mine = actions(room, role)[pid];
    const submit = (v) => Store.submitResponse(code, key, pid, v);
    const alive = Object.keys(r.assignments).filter((p) => !dead[p]);
    const wolfish = (p) => isWolfish(effectiveTeam(r, p, dead));
    const nm = (id) => nameOf(room, id);
    const card = el("div", { class: "card stack ww-action" }, []);
    const title = (t) => card.appendChild(el("div", { class: "ww-action-title" }, [t]));
    const note = (t) => card.appendChild(el("p", { class: "ww-note" }, [t]));
    const done = (t) => card.appendChild(el("p", { class: "ww-result yes" }, [t]));

    if (role === "werewolf") {
      title(T("act.p.wolves", "Choose tonight's victim with your pack"));
      card.appendChild(pickList(room, pid, { key, ids: alive.filter((p) => !wolfish(p)), count: 1, instant: true, current: mine, onDone: submit }));
      const acts = actions(room, role);
      const lines = Object.entries(acts).filter(([, t]) => t).map(([w, t]) => nm(w) + " → " + nm(t));
      if (lines.length) note(T("act.p.packVotes", "Pack votes: ") + lines.join(" · "));
      note(T("act.p.wolvesHint", "You can change your choice until the moderator closes your eyes."));
      return card;
    }
    if (mine !== undefined) {
      title(T("act.p.done", "Done. Close your eyes."));
      // online the phone only gets the card once the server has seen the choice
      if (role === "fortune_teller" && mine) {
        const seen = ROLE[r.assignments[mine]];
        if (seen) done(fmt(T("act.p.seerResult", "{name} is the {role}."), { name: nm(mine), role: seen.name }));
        else note(T("act.p.revealing", "Turning the card over…"));
      }
      if (role === "fox" && mine) {
        // the moderator's phone knows every card and works out the answer
        const fr = r.foxResult;
        if (fr && fr.night === r.cycle.number && fr.pid === mine)
          done(fr.yes ? T("act.p.foxYes", "YES: there is a Werewolf among them. You keep your power.") : T("act.p.foxNo", "NO: no Werewolf among them. You lose your power."));
        else note(T("act.p.foxWait", "The moderator's phone is checking…"));
      }
      return card;
    }
    if (role === "fortune_teller") {
      title(T("act.p.seer", "Whose card do you want to see?"));
      card.appendChild(pickList(room, pid, { key, ids: alive.filter((p) => p !== pid), count: 1, onDone: submit }));
    } else if (role === "cupid") {
      title(T("act.p.cupid", "Choose the two Lovers (you may choose yourself)"));
      card.appendChild(pickList(room, pid, { key, ids: alive.slice(), count: 2, onDone: submit }));
    } else if (role === "wild_child") {
      title(T("act.p.wild", "Choose your role model"));
      card.appendChild(pickList(room, pid, { key, ids: alive.filter((p) => p !== pid), count: 1, onDone: submit }));
    } else if (role === "wolf_hound") {
      title(T("act.p.hound", "Which side do you choose? This is final."));
      card.appendChild(el("div", { class: "ww-tool" }, [btn(T("tool.houndVillage", "Villager"), () => submit("village"), "secondary"), btn(T("tool.houndWolf", "Werewolf"), () => submit("wolf"), "secondary")]));
    } else if (role === "infected_father") {
      const v = tonightVictim(r);
      if (!v) {
        title(T("act.p.waitVictim", "Waiting for the pack's victim…"));
      } else {
        title(fmt(T("act.p.infect", "Infect {name} instead of killing them? (once per game)"), { name: nm(v) }));
        card.appendChild(el("div", { class: "ww-tool" }, [btn(T("act.p.yes", "Yes, infect"), () => submit(true), "secondary"), btn(T("act.p.no", "No"), () => submit(false), "secondary")]));
      }
    } else if (role === "big_bad_wolf") {
      title(T("act.p.bigbad", "Choose your second victim"));
      card.appendChild(pickList(room, pid, { key, ids: alive.filter((p) => !wolfish(p) && p !== tonightVictim(r)), count: 1, onDone: submit }));
    } else if (role === "white_werewolf") {
      title(T("act.p.white", "Devour a Werewolf tonight?"));
      card.appendChild(pickList(room, pid, { key, ids: alive.filter((p) => p !== pid && wolfish(p)), count: 1, onDone: submit }));
      card.appendChild(btn(T("act.p.skip", "Nobody tonight"), () => submit(null), "ghost full"));
    } else if (role === "fox") {
      title(T("act.p.fox", "Point at a player: is there a Werewolf among them and their two neighbours?"));
      card.appendChild(pickList(room, pid, { key, ids: alive.slice(), count: 1, onDone: submit }));
    } else if (role === "piper") {
      title(T("act.p.piper", "Charm two players"));
      const choices = alive.filter((p) => p !== pid && !(r.charmed || []).includes(p));
      card.appendChild(pickList(room, pid, { key, ids: choices, count: Math.min(2, choices.length), onDone: (v) => submit([].concat(v)) }));
    } else if (role === "witch") {
      const v = tonightVictim(r);
      title(v ? fmt(T("act.p.witchVictim", "Tonight the wolves attacked {name}."), { name: nm(v) }) : T("act.p.witchNoVictim", "Nobody was attacked tonight (yet)."));
      const d = (drafts[key] = drafts[key] || { heal: false, poison: null });
      if (v && !r.witchHeal) {
        const h = btn(T("act.p.heal", "Use the healing potion"), () => {
          d.heal = !d.heal;
          h.classList.toggle("secondary", !d.heal);
        }, d.heal ? "" : "secondary");
        card.appendChild(h);
      }
      if (!r.witchPoison) {
        note(T("act.p.poisonHint", "Poison someone? (optional)"));
        const s2 = select(room, d.poison, (val) => (d.poison = val), (p) => !dead[p], T("act.p.noPoison", "No poison"));
        card.appendChild(s2);
      }
      card.appendChild(btn(T("act.confirm", "Confirm"), () => submit({ heal: !!d.heal, poison: d.poison || null }), "full"));
    }
    return card;
  }

  function votePanel(room, pid) {
    const r = room.round;
    if (!r.phoneVote || r.cycle.kind !== "day") return null;
    const vs = voteState(room);
    if (!vs) return null;
    const dead = deadMap(room);
    if (dead[pid]) return null;
    const code = room.code;
    const nm = (id) => nameOf(room, id);
    const card = el("div", { class: "card stack ww-action" }, []);
    if (vs.vote.open) {
      const mine = vs.ballots[pid];
      if (mine) {
        card.appendChild(el("div", { class: "ww-action-title" }, [fmt(T("vote.youVoted", "You voted for {name}. Your vote is locked."), { name: nm(mine) })]));
        return card;
      }
      card.appendChild(el("div", { class: "ww-action-title" }, [T("vote.ask", "Who should leave the village?")]));
      if (r.sheriff === pid) card.appendChild(el("p", { class: "ww-note" }, [T("vote.double", "You are the Sheriff: your vote counts double.")]));
      const partner = loversPair(r) && r.lovers.includes(pid) ? r.lovers.find((x) => x !== pid) : null;
      const ids = vs.voters.filter((p) => p !== pid && p !== partner);
      card.appendChild(pickList(room, pid, { key: voteKey(r) + "_" + pid, ids, count: 1, onDone: (v) => Store.submitResponse(code, voteKey(r), pid, v) }));
      if (partner) card.appendChild(el("p", { class: "ww-note" }, [T("vote.noLover", "You can't vote against your Lover.")]));
      return card;
    }
    if (vs.needsTie && vs.sheriffAlive && r.sheriff === pid) {
      card.appendChild(el("div", { class: "ww-action-title" }, [T("vote.tieAsk", "It's a tie. As Sheriff, you decide who leaves:")]));
      card.appendChild(pickList(room, pid, { key: voteKey(r) + "_tie", ids: vs.top.slice(), count: 1, onDone: (v) => Store.submitResponse(code, voteKey(r) + "_tie", pid, v) }));
      return card;
    }
    card.appendChild(el("p", { class: "ww-note" }, [vs.result ? fmt(T("vote.out", "The village votes out {name}."), { name: nm(vs.result) }) : T("vote.closedNow", "voting closed")]));
    return card;
  }

  function renderCardPlayer(container, room, pid) {
    const r = room.round;
    const dead = deadMap(room);
    const isDead = !!dead[pid];
    if (faceUpGame !== r.gameNo) {
      faceUp = false;
      faceUpGame = r.gameNo;
    }
    const showFace = faceUp || isDead || r.phase === "over";
    let noteBoxes = null;
    container.appendChild(
      el("p", { class: "center-note", style: "padding:0 0 0.5rem;" }, [
        r.phase === "over" ? T("board.over", "Game over") : cycleLabel(r.cycle),
      ])
    );
    if (r.phase !== "over") {
      const panel = actionPanel(room, pid) || votePanel(room, pid);
      if (panel) container.appendChild(panel);
    }
    const card = el("div", { class: "ww-card" + (showFace ? " flipped" : "") + (isDead ? " dead" : "") }, [
      el("div", { class: "ww-inner" }, [
        el("div", { class: "ww-face ww-back" }, [
          el("div", { class: "ww-icon", html: BACK_ICON }, []),
          el("div", { class: "ww-back-title" }, ["Miller's Hollow"]),
          el("div", { class: "ww-back-hint" }, [T("me.tapReveal", "Tap to flip your card. Make sure nobody is looking!")]),
        ]),
        roleFace(r.assignments[pid]),
      ]),
    ]);
    if (!isDead && r.phase !== "over") {
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", T("me.cardAria", "Your role card, tap to flip"));
      const toggle = () => {
        faceUp = !faceUp;
        card.classList.toggle("flipped", faceUp);
        hint.textContent = faceUp ? T("me.tapHide", "Tap the card again to hide it.") : "";
        if (noteBoxes) {
          noteBoxes[0].hidden = !faceUp;
          noteBoxes[1].hidden = faceUp;
        }
      };
      card.onclick = toggle;
      card.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      };
    }
    container.appendChild(card);
    const hint = el("p", { class: "center-note" }, [showFace && !isDead && r.phase !== "over" ? T("me.tapHide", "Tap the card again to hide it.") : ""]);
    container.appendChild(hint);

    if (r.phase === "over") {
      if (r.winner) container.appendChild(winnerBanner(room, r.winner));
      return;
    }
    if (isDead) {
      container.appendChild(el("div", { class: "card ww-out" }, [T("me.outTitle", "You are out. Your card is now open for everyone. Stay quiet and enjoy the show!")]));
      return;
    }
    const notes = personalNotes(room, pid);
    if (notes.length) {
      const box = el("div", { class: "card stack ww-notes" }, []);
      notes.forEach((n) => box.appendChild(el("p", {}, [n])));
      const teaser = el("p", { class: "ww-note center-note" }, [T("me.secretInfo", "Your card holds some secret info. Flip it to read.")]);
      box.hidden = !showFace;
      teaser.hidden = showFace;
      noteBoxes = [box, teaser];
      container.appendChild(box);
      container.appendChild(teaser);
    }
    // eliminated button with a 2-step confirm
    let armed = false;
    const outBtn = btn(T("me.outButton", "I've been eliminated"), () => {
      if (!armed) {
        armed = true;
        outBtn.textContent = T("me.outConfirm", "Sure? Tap again to reveal your card");
        outBtn.classList.add("ww-danger");
        setTimeout(() => {
          armed = false;
          outBtn.textContent = T("me.outButton", "I've been eliminated");
          outBtn.classList.remove("ww-danger");
        }, 4000);
        return;
      }
      setDead(room.code, r, pid, { cycle: r.cycle, by: "self", at: Date.now() });
    }, "secondary full");
    container.appendChild(outBtn);
  }

  // ---------- moderator ----------
  function nightSteps(room) {
    const r = room.round;
    const dead = deadMap(room);
    const n = r.cycle.number;
    const first = n === 1;
    const alive = Object.keys(r.assignments).filter((p) => !dead[p]);
    const holders = (role) => alive.filter((p) => r.assignments[p] === role);
    const has = (role) => holders(role).length > 0;
    const names = (ids) => ids.map((id) => nameOf(room, id)).join(", ");
    const elderByVillage = Object.keys(dead).some((p) => r.assignments[p] === "elder" && dead[p].cycle && dead[p].cycle.kind === "day");
    const powerNote = elderByVillage ? " " + T("night.noPowers", "(Villagers lost their powers: the Elder was killed by the village.)") : "";
    const anyWolfDead = Object.keys(dead).some((p) => isWolfish(effectiveTeam(r, p, dead)) && r.assignments[p] !== "white_werewolf");
    const steps = [];
    const step = (role, text, tool, act) => steps.push({ role, text, tool, act });

    if (first && has("cupid")) step("cupid", fmt(T("night.cupid", "Cupid ({who}) wakes and points at two players: they become the Lovers."), { who: names(holders("cupid")) }), "lovers", "cupid");
    if (first && loversPair(r)) step("cupid", fmt(T("night.lovers", "Tap the Lovers ({who}) on the shoulder: they open their eyes, see each other and close them again."), { who: names(r.lovers) }));
    if (has("fortune_teller")) step("fortune_teller", fmt(T("night.seer", "Fortune Teller ({who}) points at a player. Show them that player's card."), { who: names(holders("fortune_teller")) }) + powerNote, null, elderByVillage ? null : "fortune_teller");
    if (first && has("sister")) step("sister", fmt(T("night.sisters", "The Sisters ({who}) wake up and recognise each other."), { who: names(holders("sister")) }));
    if (first && has("wild_child")) step("wild_child", fmt(T("night.wild", "Wild Child ({who}) points at a role model."), { who: names(holders("wild_child")) }), "wild", "wild_child");
    if (first && has("wolf_hound")) step("wolf_hound", fmt(T("night.hound", "Wolf Hound ({who}) chooses: villager or Werewolf."), { who: names(holders("wolf_hound")) }), "hound", "wolf_hound");
    const pack = alive.filter((p) => isWolfish(effectiveTeam(r, p, dead)));
    if (pack.length)
      step("werewolf", fmt(T("night.wolves", "Werewolves ({who}) wake up, recognise each other and choose a victim. The Little Girl may peek."), { who: names(pack) }), null, "werewolf");
    if (has("white_werewolf") && n % 2 === 0)
      step("white_werewolf", fmt(T("night.white", "White Werewolf ({who}) wakes alone and may devour a Werewolf."), { who: names(holders("white_werewolf")) }), null, "white_werewolf");
    if (has("infected_father") && !r.infected)
      step("infected_father", fmt(T("night.infect", "Infected Father ({who}): infect tonight's victim instead of killing them? (once per game)"), { who: names(holders("infected_father")) }), "infect", "infected_father");
    if (has("big_bad_wolf") && !anyWolfDead)
      step("big_bad_wolf", fmt(T("night.bigbad", "Big Bad Wolf ({who}) wakes alone and devours a second victim (not a wolf)."), { who: names(holders("big_bad_wolf")) }), null, "big_bad_wolf");
    if (has("witch") && (!r.witchHeal || !r.witchPoison))
      step("witch", fmt(T("night.witch", "Witch ({who}): show tonight's victim. Heal them? Poison someone?"), { who: names(holders("witch")) }) + powerNote, "witch", elderByVillage ? null : "witch");
    if (has("fox") && !r.foxLost)
      step("fox", fmt(T("night.fox", "Fox ({who}) points at a player. Nod if a Werewolf is among them and their two neighbours; if not, the Fox loses the power."), { who: names(holders("fox")) }) + powerNote, elderByVillage ? null : "fox", elderByVillage ? null : "fox");
    if (has("piper")) step("piper", fmt(T("night.piper", "Piper ({who}) charms two players."), { who: names(holders("piper")) }), "charm", "piper");
    if ((r.charmed || []).length) step("piper", T("night.charmed", "Tap the charmed players: they open their eyes, see each other, close them again."));
    if (has("bear_tamer")) {
      const growl = !elderByVillage && bearGrowls(r, dead);
      step("bear_tamer", (growl ? T("night.bearGrowl", "Dawn: GROWL! A Werewolf sits right next to the Bear Tamer.") : T("night.bearQuiet", "Dawn: stay silent. No Werewolf sits next to the Bear Tamer.")) + powerNote);
    }
    return steps;
  }

  function alerts(room) {
    const r = room.round;
    const dead = deadMap(room);
    const out = [];
    const now = (p) => dead[p] && dead[p].cycle && dead[p].cycle.kind === r.cycle.kind && dead[p].cycle.number === r.cycle.number;
    if (loversPair(r)) {
      const [a, b] = r.lovers;
      if (dead[a] && !dead[b]) out.push({ text: fmt(T("alert.grief", "{dead} died, so {other} dies of grief right away."), { dead: nameOf(room, a), other: nameOf(room, b) }), kill: b });
      if (dead[b] && !dead[a]) out.push({ text: fmt(T("alert.grief", "{dead} died, so {other} dies of grief right away."), { dead: nameOf(room, b), other: nameOf(room, a) }), kill: a });
    }
    Object.keys(dead).forEach((p) => {
      const role = r.assignments[p];
      if (role === "hunter" && now(p)) out.push({ text: fmt(T("alert.hunter", "{name} was the Hunter: they shoot one player now."), { name: nameOf(room, p) }) });
      if (role === "knight" && dead[p].cycle && dead[p].cycle.kind === "night") {
        const kn = dead[p].cycle.number;
        const window = (r.cycle.kind === "day" && r.cycle.number === kn) || (r.cycle.kind === "night" && r.cycle.number === kn + 1);
        const victim = knightVictim(r, dead);
        if (window && victim)
          out.push({
            text: fmt(T("alert.knight", "If the wolves ate the Knight: {name} is the first Werewolf to his left and dies of tetanus during the next night."), { name: nameOf(room, victim) }),
            kill: r.cycle.kind === "night" ? victim : null,
          });
      }
      if (role === "elder" && dead[p].cycle && dead[p].cycle.kind === "day" && now(p))
        out.push({ text: T("alert.elder", "The village killed the Elder: all villagers lose their special powers.") });
    });
    if (r.sheriff && dead[r.sheriff]) out.push({ text: T("alert.sheriff", "The Sheriff died and names a successor."), tool: "sheriff" });
    if (r.wildModel && dead[r.wildModel] && !dead[Object.keys(r.assignments).find((p) => r.assignments[p] === "wild_child")])
      out.push({ text: T("alert.wild", "The Wild Child's role model died: the Wild Child is now a Werewolf.") });
    return out;
  }

  function select(room, value, onChange, filter, placeholder) {
    const s = el("select", { class: "ww-select" }, []);
    s.appendChild(el("option", { value: "" }, [placeholder || T("tool.choose", "Choose…")]));
    Object.keys(room.round.assignments)
      .filter(filter || (() => true))
      .sort((a, b) => nameOf(room, a).localeCompare(nameOf(room, b)))
      .forEach((pid) => {
        const o = el("option", { value: pid }, [nameOf(room, pid)]);
        if (pid === value) o.selected = true;
        s.appendChild(o);
      });
    s.onchange = () => onChange(s.value || null);
    return s;
  }

  function foxResult(room, target) {
    const r = room.round;
    const dead = deadMap(room);
    const group = foxGroup(r, target, dead).map((p) => nameOf(room, p)).join(", ");
    const yes = foxFindsWolf(r, target, dead);
    return el("p", { class: "ww-result " + (yes ? "yes" : "no") }, [
      yes
        ? fmt(T("tool.foxYes", "YES: a Werewolf is among {group}. The Fox keeps the power."), { group })
        : fmt(T("tool.foxNo", "NO: no Werewolf among {group}. The Fox loses the power."), { group }),
    ]);
  }

  function toolUI(kind, room) {
    const r = room.round;
    const code = room.code;
    const dead = deadMap(room);
    const box = el("div", { class: "ww-tool" }, []);
    if (kind === "lovers") {
      const [a, b] = r.lovers || [null, null];
      const setL = (x, y) => patchRound(code, { lovers: x || y ? [x, y] : null });
      box.appendChild(select(room, a, (v) => setL(v, b), null, T("tool.lover1", "Lover 1…")));
      box.appendChild(select(room, b, (v) => setL(a, v), null, T("tool.lover2", "Lover 2…")));
    } else if (kind === "wild") {
      const wc = Object.keys(r.assignments).find((p) => r.assignments[p] === "wild_child");
      box.appendChild(select(room, r.wildModel, (v) => patchRound(code, { wildModel: v }), (p) => p !== wc, T("tool.model", "Role model…")));
    } else if (kind === "hound") {
      box.appendChild(btn(T("tool.houndVillage", "Villager"), () => patchRound(code, { hound: "village" }), r.hound === "village" ? "" : "secondary"));
      box.appendChild(btn(T("tool.houndWolf", "Werewolf"), () => patchRound(code, { hound: "wolf" }), r.hound === "wolf" ? "" : "secondary"));
    } else if (kind === "infect") {
      box.appendChild(
        select(room, r.infected, (v) => patchRound(code, { infected: v }), (p) => !dead[p] && !isWolfish(effectiveTeam(r, p, dead)), T("tool.infect", "Infected player…"))
      );
    } else if (kind === "witch") {
      box.appendChild(btn(T("tool.healUsed", "Healing potion used"), () => patchRound(code, { witchHeal: !r.witchHeal }), r.witchHeal ? "" : "secondary"));
      box.appendChild(btn(T("tool.poisonUsed", "Poison used"), () => patchRound(code, { witchPoison: !r.witchPoison }), r.witchPoison ? "" : "secondary"));
    } else if (kind === "fox") {
      const tgt = r.foxCheck && r.foxCheck.night === r.cycle.number ? r.foxCheck.pid : null;
      if (r.cycle.kind === "night" && !r.foxLost) {
        box.appendChild(select(room, tgt, (v) => patchRound(code, { foxCheck: v ? { night: r.cycle.number, pid: v } : null }), (p) => !dead[p], T("tool.foxTarget", "Fox points at…")));
        if (tgt) box.appendChild(foxResult(room, tgt));
      }
      box.appendChild(btn(T("tool.foxLost", "Fox lost the power"), () => patchRound(code, { foxLost: !r.foxLost }), r.foxLost ? "" : "secondary"));
    } else if (kind === "foxLostOnly") {
      box.appendChild(btn(T("tool.foxLost", "Fox lost the power"), () => patchRound(code, { foxLost: !r.foxLost }), r.foxLost ? "" : "secondary"));
    } else if (kind === "charm") {
      const piper = Object.keys(r.assignments).find((p) => r.assignments[p] === "piper");
      Object.keys(r.assignments)
        .filter((p) => p !== piper && !dead[p])
        .sort((a, b) => nameOf(room, a).localeCompare(nameOf(room, b)))
        .forEach((p) => {
          const on = (r.charmed || []).includes(p);
          box.appendChild(
            btn(nameOf(room, p), () => {
              const cur = Store.getRoom(code).round.charmed || [];
              patchRound(code, { charmed: on ? cur.filter((x) => x !== p) : cur.concat(p) });
            }, on ? "" : "secondary")
          );
        });
    } else if (kind === "sheriff") {
      box.appendChild(select(room, r.sheriff && !dead[r.sheriff] ? r.sheriff : null, (v) => patchRound(code, { sheriff: v }), (p) => !dead[p], T("tool.sheriff", "Sheriff…")));
    }
    return box;
  }

  // what the phones answered for a woken role, plus buttons to apply it
  function actSummary(room, role) {
    const r = room.round;
    const code = room.code;
    const dead = deadMap(room);
    const acts = actions(room, role);
    const box = el("div", { class: "ww-act-sum" }, []);
    const nm = (id) => nameOf(room, id);
    const vals = Object.values(acts);
    const line = (t) => box.appendChild(el("p", {}, [t]));
    const apply = (label, patch, done) => box.appendChild(btn(done ? "✓ " + label : label, () => patchRound(code, patch), done ? "" : "secondary"));
    if (!vals.length) {
      line(T("act.waiting", "Waiting for the phone(s)…"));
      return box;
    }
    if (role === "werewolf") {
      const tally = {};
      Object.entries(acts).forEach(([w, target]) => target && (tally[target] = (tally[target] || []).concat(nm(w))));
      Object.entries(tally)
        .sort((a, b) => b[1].length - a[1].length)
        .forEach(([target, voters]) => {
          const isSet = tonightVictim(r) === target;
          box.appendChild(
            el("div", { class: "ww-tool" }, [
              el("span", {}, [nm(target) + " ← " + voters.join(", ")]),
              btn(isSet ? "✓ " + T("act.victimSet", "Tonight's victim") : T("act.setVictim", "Make victim"), () => patchRound(code, { nightVictim: { night: r.cycle.number, pid: target } }), isSet ? "" : "secondary"),
            ])
          );
        });
    } else if (role === "fortune_teller") {
      vals.forEach((t) => t && line(fmt(T("act.seer", "Looked at {name}: {role}"), { name: nm(t), role: ROLE[r.assignments[t]] ? ROLE[r.assignments[t]].name : "?" })));
    } else if (role === "cupid") {
      const v = vals[0];
      if (v && v[0] && v[1]) {
        line(fmt(T("act.cupid", "Lovers chosen: {a} & {b}"), { a: nm(v[0]), b: nm(v[1]) }));
        apply(T("act.apply", "Apply"), { lovers: [v[0], v[1]] }, loversPair(r) && r.lovers.includes(v[0]) && r.lovers.includes(v[1]));
      }
    } else if (role === "wild_child") {
      const v = vals[0];
      line(fmt(T("act.wild", "Role model: {name}"), { name: nm(v) }));
      apply(T("act.apply", "Apply"), { wildModel: v }, r.wildModel === v);
    } else if (role === "wolf_hound") {
      const v = vals[0];
      line(v === "wolf" ? T("act.houndWolf", "Chose the wolves") : T("act.houndVillage", "Chose the village"));
      apply(T("act.apply", "Apply"), { hound: v }, r.hound === v);
    } else if (role === "infected_father") {
      const v = vals[0];
      const victim = tonightVictim(r);
      if (v && victim) {
        line(fmt(T("act.infectYes", "Infect {name}: they become a Werewolf and do NOT die."), { name: nm(victim) }));
        apply(T("act.apply", "Apply"), { infected: victim }, r.infected === victim);
      } else line(T("act.infectNo", "No infection tonight."));
    } else if (role === "big_bad_wolf" || role === "white_werewolf") {
      vals.forEach((t) => line(t ? fmt(T("act.devours", "Devours {name}"), { name: nm(t) }) : T("act.nobody", "Nobody tonight")));
    } else if (role === "witch") {
      const v = vals[0] || {};
      if (v.heal) line(fmt(T("act.heal", "Heals {name}"), { name: nm(tonightVictim(r)) }));
      if (v.poison) line(fmt(T("act.poison", "Poisons {name}"), { name: nm(v.poison) }));
      if (!v.heal && !v.poison) line(T("act.witchNothing", "Uses no potion."));
      if (v.heal || v.poison)
        apply(T("act.applyPotions", "Mark potions as used"), { witchHeal: r.witchHeal || !!v.heal, witchPoison: r.witchPoison || !!v.poison }, (!v.heal || r.witchHeal) && (!v.poison || r.witchPoison));
    } else if (role === "fox") {
      const t = vals[0];
      if (t) {
        box.appendChild(foxResult(room, t));
        if (!foxFindsWolf(r, t, dead)) apply(T("tool.foxLost", "Fox lost the power"), { foxLost: true }, r.foxLost);
      }
    } else if (role === "piper") {
      const v = vals[0] || [];
      line(fmt(T("act.charm", "Charms {names}"), { names: v.map(nm).join(" & ") }));
      const cur = r.charmed || [];
      apply(T("act.apply", "Apply"), { charmed: cur.concat(v.filter((x) => !cur.includes(x))) }, v.every((x) => cur.includes(x)));
    }
    return box;
  }

  // who is likely to die at dawn, from the phone answers (moderator double-checks)
  function dawnList(room) {
    const r = room.round;
    const dead = deadMap(room);
    const out = [];
    const victim = tonightVictim(r);
    const witch = Object.values(actions(room, "witch"))[0] || {};
    const infect = Object.values(actions(room, "infected_father"))[0];
    if (victim && !witch.heal && !(infect && r.infected === victim)) out.push(victim);
    const bbw = Object.values(actions(room, "big_bad_wolf"))[0];
    if (bbw && !out.includes(bbw)) out.push(bbw);
    if (r.cycle.number % 2 === 0) {
      const ww = Object.values(actions(room, "white_werewolf"))[0];
      if (ww && !out.includes(ww)) out.push(ww);
    }
    if (witch.poison && !out.includes(witch.poison)) out.push(witch.poison);
    return out.filter((p) => !dead[p]);
  }

  function votePanelModerator(room) {
    const r = room.round;
    const code = room.code;
    const vs = voteState(room);
    const box = el("div", { class: "stack ww-vote-mod" }, [el("div", { class: "field-label" }, [T("vote.title", "Vote on phones")])]);
    if (!vs) {
      box.appendChild(btn(T("vote.open", "Open the vote"), () => patchRound(code, { vote: { id: Date.now(), open: true, cycle: r.cycle } }), "full"));
      return box;
    }
    box.appendChild(voteResults(room, vs));
    if (vs.vote.open) {
      box.appendChild(btn(T("vote.close", "Close the vote"), () => patchRound(code, { vote: { ...vs.vote, open: false } }), "full"));
    } else {
      if (vs.result)
        box.appendChild(
          btn(fmt(T("mod.eliminate", "Eliminate {name}"), { name: nameOf(room, vs.result) }), () => setDead(code, r, vs.result, { cycle: r.cycle, by: "vote", at: Date.now() }), "full")
        );
      box.appendChild(btn(T("vote.again", "Start a new vote"), () => patchRound(code, { vote: { id: Date.now(), open: true, cycle: r.cycle } }), "ghost full"));
    }
    return box;
  }

  function voteResults(room, vs) {
    const r = room.round;
    const nm = (id) => nameOf(room, id);
    const box = el("div", { class: "ww-vote-res" }, []);
    box.appendChild(el("p", { class: "ww-note" }, [fmt(T("vote.progress", "{n} of {total} voted"), { n: Object.keys(vs.ballots).length, total: vs.voters.length }) + (vs.vote.open ? " · " + T("vote.openNow", "voting is open") : " · " + T("vote.closedNow", "voting closed"))]));
    if (vs.vote.open) return box;
    const max = Math.max(1, ...Object.values(vs.tally));
    Object.entries(vs.tally)
      .sort((a, b) => b[1] - a[1])
      .forEach(([target, w]) => {
        box.appendChild(
          el("div", { class: "ww-vote-row" + (vs.result === target ? " top" : "") }, [
            el("span", { class: "ww-vote-name" }, [nm(target)]),
            el("span", { class: "ww-vote-bar" }, [el("i", { style: "width:" + (w / max) * 100 + "%" }, [])]),
            el("span", { class: "ww-vote-n" }, [String(w)]),
            el("span", { class: "ww-vote-by" }, [vs.by[target].map((v) => nm(v) + (r.sheriff === v ? " ★×2" : "")).join(", ")]),
          ])
        );
      });
    if (vs.result) box.appendChild(el("p", { class: "ww-result no" }, [fmt(T("vote.out", "The village votes out {name}."), { name: nm(vs.result) })]));
    else if (vs.needsTie)
      box.appendChild(
        el("p", { class: "ww-result" }, [
          vs.sheriffAlive
            ? fmt(T("vote.tieSheriff", "Tie between {names}. The Sheriff decides on their phone."), { names: vs.top.map(nm).join(" & ") })
            : fmt(T("vote.tieNoSheriff", "Tie between {names}. No Sheriff: vote again or let the moderator decide."), { names: vs.top.map(nm).join(" & ") }),
        ])
      );
    else if (!Object.keys(vs.tally).length) box.appendChild(el("p", { class: "ww-note" }, [T("vote.none", "Nobody voted.")]));
    return box;
  }

  // The Fox's phone can't see the other cards, so the moderator's phone
  // (which sees them all) answers his question once.
  function publishFoxResult(room, dead) {
    const r = room.round;
    if (r.phase === "over" || r.cycle.kind !== "night") return;
    const fox = holderOf(r, "fox");
    const target = fox && actions(room, "fox")[fox];
    if (!target || typeof target !== "string") return;
    const fr = r.foxResult;
    if (fr && fr.night === r.cycle.number && fr.pid === target) return;
    const yes = foxFindsWolf(r, target, dead);
    setTimeout(() => {
      const now = Store.getRoom(room.code);
      const cur = now && now.round && now.round.foxResult;
      if (cur && cur.night === r.cycle.number && cur.pid === target) return;
      patchRound(room.code, { foxResult: { night: r.cycle.number, pid: target, yes } });
    }, 0);
  }

  function renderModerator(container, room) {
    const r = room.round;
    const code = room.code;
    const dead = deadMap(room);
    publishFoxResult(room, dead);
    const win = r.phase === "over" ? r.winner : computeWinner(room);

    if (r.phase === "over") {
      container.appendChild(el("p", { class: "center-note" }, [T("mod.title", "You are the moderator")]));
      if (win) container.appendChild(winnerBanner(room, win));
      container.appendChild(
        btn(T("mod.reopen", "Oops, continue the game"), () => patchRound(code, { phase: "playing", winner: null }), "ghost full")
      );
    } else {
      // phase control
      const isNight = r.cycle.kind === "night";
      const next = isNight ? { kind: "day", number: r.cycle.number } : { kind: "night", number: r.cycle.number + 1 };
      const prev = isNight
        ? { kind: "day", number: r.cycle.number - 1 }
        : { kind: "night", number: r.cycle.number };
      const head = el("div", { class: "card ww-mod-head", "data-night": isNight ? "1" : "0" }, [
        el("div", { class: "field-label" }, [T("mod.title", "You are the moderator")]),
        el("div", { class: "ww-mod-phase" }, [cycleLabel(r.cycle)]),
        btn(fmt(T("mod.startNext", "Start {label}"), { label: cycleLabel(next) }), () => patchRound(code, { cycle: next }), "full"),
      ]);
      const canBack = !(r.cycle.kind === "night" && r.cycle.number === 1) && !(r.cycle.kind === "day" && r.cycle.number === 0);
      if (canBack)
        head.appendChild(
          btn(fmt(T("mod.back", "Back to {label}"), { label: cycleLabel(prev) }), () => patchRound(code, { cycle: prev }), "ghost full")
        );
      container.appendChild(head);

      // win status
      if (win && win.team) {
        const w = winnerBanner(room, win);
        w.appendChild(
          btn(T("mod.finish", "End the game & reveal all cards"), () => patchRound(code, { phase: "over", winner: win }), "full")
        );
        container.appendChild(w);
      } else if (win) {
        container.appendChild(el("p", { class: "ww-note center-note" }, [T("mod.goesOn", "The game goes on: ") + win.summary]));
      }

      // alerts
      alerts(room).forEach((a) => {
        const box = el("div", { class: "card ww-alert" }, [el("p", {}, [a.text])]);
        if (a.kill)
          box.appendChild(btn(fmt(T("mod.eliminate", "Eliminate {name}"), { name: nameOf(room, a.kill) }), () => setDead(code, r, a.kill, { cycle: r.cycle, by: "moderator", at: Date.now() }), "secondary"));
        if (a.tool) box.appendChild(toolUI(a.tool, room));
        container.appendChild(box);
      });

      // script
      if (isNight) {
        const steps = nightSteps(room);
        const box = el("div", { class: "card stack" }, [el("div", { class: "field-label" }, [T("mod.script", "Tonight's script, in order")])]);
        if (!steps.length) box.appendChild(el("p", { class: "ww-note" }, [T("mod.noSteps", "Nobody wakes up tonight.")]));
        steps.forEach((s, i) => {
          const row = el("div", { class: "ww-step" }, [el("span", { class: "ww-step-n" }, [String(i + 1)]), el("div", {}, [el("p", {}, [s.text])])]);
          if (r.phoneNight && s.act) {
            const awake = r.active && r.active.night === r.cycle.number && r.active.role === s.act;
            row.lastChild.appendChild(
              btn(awake ? T("act.sleep", "Close their eyes (hide on phones)") : T("act.wake", "Wake on phones"), () => patchRound(code, { active: awake ? null : { night: r.cycle.number, role: s.act } }), awake ? "" : "secondary")
            );
            if (awake || Object.keys(actions(room, s.act)).length) row.lastChild.appendChild(actSummary(room, s.act));
          } else if (s.tool) row.lastChild.appendChild(toolUI(s.tool, room));
          box.appendChild(row);
        });
        if (r.phoneNight) {
          const dawn = dawnList(room);
          const d = el("div", { class: "ww-dawn" }, [el("div", { class: "field-label" }, [T("dawn.title", "Dawn: likely victims (check the Elder, Little Girl and Knight yourself)")])]);
          if (!dawn.length) d.appendChild(el("p", { class: "ww-note" }, [T("dawn.none", "Nobody, so far.")]));
          dawn.forEach((p) =>
            d.appendChild(
              el("div", { class: "ww-tool" }, [
                el("span", {}, [nameOf(room, p)]),
                btn(fmt(T("mod.eliminate", "Eliminate {name}"), { name: nameOf(room, p) }), () => setDead(code, r, p, { cycle: r.cycle, by: "moderator", at: Date.now() }), "secondary"),
              ])
            )
          );
          box.appendChild(d);
        }
        box.appendChild(el("p", { class: "ww-note" }, [T("mod.morning", "In the morning, announce the victims. They tap \"I've been eliminated\" on their phone (or you mark them below).")]));
        container.appendChild(box);
      } else {
        const box = el("div", { class: "card stack" }, [
          el("div", { class: "field-label" }, [r.cycle.number === 0 ? T("mod.day0", "Day 0 (the Angel is in play)") : T("mod.dayTitle", "Daytime")]),
          el("p", {}, [r.cycle.number === 0 ? T("mod.day0Text", "Before the first night the village votes once. If the Angel is voted out now, the Angel wins.") : T("mod.dayText", "Let the village debate and vote. The Sheriff's vote counts double and breaks ties.")]),
          el("div", { class: "field-label" }, [T("mod.sheriffLabel", "Sheriff")]),
          toolUI("sheriff", room),
        ]);
        if (r.phoneVote) box.appendChild(votePanelModerator(room));
        container.appendChild(box);
      }
    }

    // player overview
    const list = el("div", { class: "card stack" }, [el("div", { class: "field-label" }, [T("mod.players", "All players and their cards")])]);
    Object.keys(r.assignments)
      .sort((a, b) => !!dead[a] - !!dead[b] || nameOf(room, a).localeCompare(nameOf(room, b)))
      .forEach((pid) => {
        const role = ROLE[r.assignments[pid]];
        const team = effectiveTeam(r, pid, dead);
        const tags = [];
        if (loversPair(r) && r.lovers.includes(pid)) tags.push(T("tag.lover", "Lover"));
        if (r.infected === pid) tags.push(T("tag.infected", "Infected"));
        if ((r.charmed || []).includes(pid)) tags.push(T("tag.charmed", "Charmed"));
        if (r.sheriff === pid) tags.push(T("tag.sheriff", "Sheriff"));
        if (r.wildModel === pid) tags.push(T("tag.model", "Role model"));
        if (r.assignments[pid] === "wild_child" && team === "wolf") tags.push(T("tag.turned", "Now a wolf"));
        if (r.assignments[pid] === "wolf_hound" && r.hound) tags.push(r.hound === "wolf" ? T("tag.houndWolf", "Chose wolves") : T("tag.houndVillage", "Chose village"));
        const isDead = !!dead[pid];
        const row = el("div", { class: "ww-mod-row" + (isDead ? " dead" : ""), "data-team": role ? role.team : "village" }, [
          el("div", { class: "ww-mod-who" }, [
            el("strong", {}, [nameOf(room, pid)]),
            el("span", {}, [(role ? role.name : "?") + (isDead ? " · " + cycleLabel(dead[pid].cycle) : "")]),
            tags.length ? el("span", { class: "ww-tags" }, [tags.join(" · ")]) : null,
          ]),
        ]);
        if (r.phase !== "over")
          row.appendChild(
            isDead
              ? btn(T("mod.revive", "Undo"), () => setDead(code, r, pid, null), "ghost")
              : btn(T("mod.kill", "Out"), () => setDead(code, r, pid, { cycle: r.cycle, by: "moderator", at: Date.now() }), "secondary")
          );
        list.appendChild(row);
      });
    container.appendChild(list);

    // always-available state editors
    if (r.phase !== "over") {
      const present = (id) => Object.values(r.assignments).includes(id);
      const tools = el("div", { class: "card stack" }, [el("div", { class: "field-label" }, [T("mod.tools", "Game state (fix anything here)")])]);
      const addTool = (label, kind) => tools.appendChild(el("div", {}, [el("span", { class: "ww-note" }, [label]), toolUI(kind, room)]));
      if (present("cupid")) addTool(T("tool.loversLabel", "Lovers"), "lovers");
      if (present("wild_child")) addTool(T("tool.modelLabel", "Wild Child's role model"), "wild");
      if (present("wolf_hound")) addTool(T("tool.houndLabel", "Wolf Hound's side"), "hound");
      if (present("infected_father")) addTool(T("tool.infectLabel", "Infected player"), "infect");
      if (present("piper")) addTool(T("tool.charmLabel", "Charmed players"), "charm");
      if (present("witch")) addTool(T("tool.witchLabel", "Witch's potions"), "witch");
      if (present("fox")) addTool(T("tool.foxLabel", "Fox"), "foxLostOnly");
      const order = seatOrder(r);
      const seats = el("ol", { class: "ww-seats" }, []);
      order.forEach((id, i) => {
        const move = (d) => {
          const j = i + d;
          if (j < 0 || j >= order.length) return;
          const o = order.slice();
          [o[i], o[j]] = [o[j], o[i]];
          patchRound(code, { seating: o });
        };
        seats.appendChild(
          el("li", { class: "ww-seat" + (dead[id] ? " dead" : "") }, [
            el("span", {}, [nameOf(room, id)]),
            el("span", { class: "ww-stepper" }, [btn("↑", () => move(-1), "secondary", i === 0), btn("↓", () => move(1), "secondary", i === order.length - 1)]),
          ])
        );
      });
      tools.appendChild(el("div", {}, [el("span", { class: "ww-note" }, [T("tool.seatingLabel", "Seating order (clockwise)")]), seats]));
      if (present("elder"))
        tools.appendChild(
          el("div", {}, [
            el("span", { class: "ww-note" }, [T("tool.elderLabel", "Elder")]),
            el("div", { class: "ww-tool" }, [
              btn(T("tool.elderHit", "Survived the first attack"), () => patchRound(code, { elderHit: !r.elderHit }), r.elderHit ? "" : "secondary"),
            ]),
          ])
        );
      container.appendChild(tools);
    }
  }

  function renderPlayer(container, room, playerId) {
    container.innerHTML = "";
    if (!ROLES.length || !room.round) return;
    const r = room.round;
    if (r.phase === "confirm") {
      container.appendChild(
        el("div", { class: "card" }, [
          el("p", { class: "center-note" }, [
            r.moderatorId === playerId
              ? T("wait.moderator", "You'll be the moderator. The host is confirming the cards…")
              : T("wait.player", "The cards are being checked. Get ready to draw yours…"),
          ]),
        ])
      );
      return;
    }
    if (playerId === r.moderatorId) return renderModerator(container, room);
    if (!r.assignments[playerId]) {
      container.appendChild(el("div", { class: "card" }, [el("p", { class: "center-note" }, [T("wait.late", "This game started without you. Watch along and join the next one!")])]));
      return;
    }
    renderCardPlayer(container, room, playerId);
  }

  Games.werewolf = {
    id: "werewolf",
    meta: () => ({
      title: T("title", "Werewolves of Miller's Hollow"),
      subtitle: T("subtitle", "Best Of: 28 cards, one moderator"),
      difficulty: T("difficulty", "Off-piste"),
      markerColor: "moon",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
    // exposed for tests
    _test: { balanceInfo, generateBalanced, computeWinner, effectiveTeam, nightSteps, bearGrowls, foxFindsWolf, knightVictim, voteState, dawnList, deadMap, setRoles: (d) => { ROLES = d; ROLE = {}; d.forEach((r) => (ROLE[r.id] = r)); } },
  };
})();
