/*
 * Battleship (Zeeslag) - two captains, each on their own phone.
 *
 * Flow:
 *   rules screen   - pick the two captains (anyone else watches), board
 *                    size (Quick 8x8 / Classic 10x10), "hit = shoot again"
 *   phase "placing" - each captain places the fleet on their phone
 *                    (tap a ship, rotate, tap the board; or Random) and
 *                    taps Ready. When both are ready the battle starts.
 *   phase "battle"  - the captain whose turn it is taps a cell on the
 *                    enemy board. Hit / miss / sunk is worked out on the
 *                    spot from the enemy's fleet.
 *   phase "over"    - every ship revealed, winner shown.
 *
 * round = { phase, gameNo, players [a, b], size, ships [{id, len}],
 *           extraShot, turn, log [{by, cell, hit, sunk}], winner }
 * Fleets live in responses["bs_<gameNo>_fleet"][playerId] =
 *   { value: { ships: [{ id, cells: [index...] }] } }  (index = row*size+col)
 * Only the captain whose turn it is writes the log, so two phones never
 * write the round at the same moment.
 */

(function () {
  const SETS = {
    quick: { size: 8, ships: [{ id: "battleship", len: 4 }, { id: "cruiser", len: 3 }, { id: "submarine", len: 3 }, { id: "destroyer", len: 2 }] },
    classic: {
      size: 10,
      ships: [
        { id: "carrier", len: 5 },
        { id: "battleship", len: 4 },
        { id: "cruiser", len: 3 },
        { id: "submarine", len: 3 },
        { id: "destroyer", len: 2 },
      ],
    },
  };
  const COLS = "ABCDEFGHIJ";

  function T(key, fallback) {
    const path = "games.battleship." + key;
    const v = t(path);
    return v === path ? fallback : v;
  }
  function fmt(str, vars) {
    return str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  }
  const shipName = (id) =>
    T("ship." + id, { carrier: "Carrier", battleship: "Battleship", cruiser: "Cruiser", submarine: "Submarine", destroyer: "Destroyer" }[id] || id);
  const cellName = (r, idx) => COLS[idx % r.size] + (Math.floor(idx / r.size) + 1);
  const nameOf = (room, pid) => (room.players[pid] && room.players[pid].name) || "?";
  const other = (r, pid) => r.players.find((p) => p !== pid);

  // ---------- data ----------
  function fleetKey(r) {
    return "bs_" + r.gameNo + "_fleet";
  }
  function fleetOf(room, pid) {
    const e = ((room.responses && room.responses[fleetKey(room.round)]) || {})[pid];
    return e && e.value ? e.value : null;
  }
  function shotsBy(r, pid) {
    return (r.log || []).filter((s) => s.by === pid);
  }
  function shipCells(fleet) {
    const m = {};
    ((fleet && fleet.ships) || []).forEach((s) => s.cells.forEach((c) => (m[c] = s.id)));
    return m;
  }
  // ships of `fleet` that are fully hit by `shots`
  function sunkShips(fleet, shots) {
    const hit = new Set(shots.filter((s) => s.hit).map((s) => s.cell));
    return ((fleet && fleet.ships) || []).filter((s) => s.cells.every((c) => hit.has(c))).map((s) => s.id);
  }

  // ---------- placement ----------
  function cellsFor(size, start, len, horizontal) {
    const r0 = Math.floor(start / size);
    const c0 = start % size;
    const out = [];
    for (let k = 0; k < len; k++) {
      const r = horizontal ? r0 : r0 + k;
      const c = horizontal ? c0 + k : c0;
      if (r >= size || c >= size) return null;
      out.push(r * size + c);
    }
    return out;
  }
  function randomFleet(size, ships) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const used = new Set();
      const placed = [];
      let ok = true;
      for (const s of ships) {
        let cells = null;
        for (let k = 0; k < 200 && !cells; k++) {
          const c = cellsFor(size, Math.floor(Math.random() * size * size), s.len, Math.random() < 0.5);
          if (c && c.every((x) => !used.has(x))) cells = c;
        }
        if (!cells) {
          ok = false;
          break;
        }
        cells.forEach((x) => used.add(x));
        placed.push({ id: s.id, cells });
      }
      if (ok) return placed;
    }
    return [];
  }

  // per-phone draft while placing (not shared until Ready)
  let draft = null;
  function getDraft(r, pid) {
    const key = r.gameNo + ":" + pid;
    if (!draft || draft.key !== key) draft = { key, placed: {}, selected: r.ships[0].id, horizontal: true, error: false };
    return draft;
  }

  // ---------- board ----------
  // cellInfo(idx) -> { cls, label, tap }
  function board(r, cellInfo, opts) {
    const n = r.size;
    const g = el("div", { class: "bs-board" + (opts && opts.small ? " small" : ""), style: "--n:" + n }, []);
    g.appendChild(el("span", { class: "bs-axis" }, []));
    for (let c = 0; c < n; c++) g.appendChild(el("span", { class: "bs-axis" }, [COLS[c]]));
    for (let row = 0; row < n; row++) {
      g.appendChild(el("span", { class: "bs-axis" }, [String(row + 1)]));
      for (let c = 0; c < n; c++) {
        const idx = row * n + c;
        const info = cellInfo(idx) || {};
        const cell = el(info.tap ? "button" : "span", { class: "bs-cell " + (info.cls || ""), "aria-label": cellName(r, idx) + (info.label ? ", " + info.label : "") }, []);
        if (info.tap) cell.onclick = info.tap;
        g.appendChild(cell);
      }
    }
    return g;
  }

  // what a captain knows about the enemy board
  function targetInfo(room, shooter) {
    const r = room.round;
    // only the shots are used: online the enemy fleet stays on the server
    const shots = shotsBy(r, shooter);
    const sunkCells = new Set();
    shots.forEach((s) => (s.sunkCells || []).forEach((c) => sunkCells.add(c)));
    const byCell = {};
    shots.forEach((s) => (byCell[s.cell] = s));
    return (idx) => {
      const s = byCell[idx];
      if (!s) return { cls: "" };
      if (s.hit && sunkCells.has(idx)) return { cls: "sunk", label: T("sunkLabel", "sunk") };
      return s.hit ? { cls: "hit", label: T("hitLabel", "hit") } : { cls: "miss", label: T("missLabel", "miss") };
    };
  }
  // a captain's own board: ships plus incoming shots
  function ownInfo(room, owner, reveal) {
    const r = room.round;
    const fleet = fleetOf(room, owner);
    const cells = shipCells(fleet);
    const incoming = {};
    shotsBy(r, other(r, owner)).forEach((s) => (incoming[s.cell] = s));
    const sunk = new Set(sunkShips(fleet, shotsBy(r, other(r, owner))));
    return (idx) => {
      const s = incoming[idx];
      const ship = cells[idx] && (reveal !== false || (s && s.hit));
      let cls = ship ? "ship" : "";
      if (s) cls += s.hit ? (sunk.has(cells[idx]) ? " sunk" : " hit") : " miss";
      return { cls };
    };
  }

  function fleetStatus(room, owner) {
    const r = room.round;
    const sunk = new Set(shotsBy(r, other(r, owner)).filter((s) => s.sunk).map((s) => s.sunk));
    return el(
      "div",
      { class: "bs-fleet" },
      r.ships.map((s) => el("span", { class: "bs-chip" + (sunk.has(s.id) ? " sunk" : "") }, [shipName(s.id) + " " + s.len]))
    );
  }

  function lastShotLine(room) {
    const r = room.round;
    const last = (r.log || [])[r.log.length - 1];
    if (!last) return null;
    const who = nameOf(room, last.by);
    const where = cellName(r, last.cell);
    const text = last.sunk
      ? fmt(T("log.sunk", "{who} fires at {cell}: HIT, and sinks the {ship}!"), { who, cell: where, ship: shipName(last.sunk) })
      : last.hit
        ? fmt(T("log.hit", "{who} fires at {cell}: HIT!"), { who, cell: where })
        : fmt(T("log.miss", "{who} fires at {cell}: splash, a miss."), { who, cell: where });
    return el("p", { class: "bs-last " + (last.hit ? "hit" : "miss") }, [text]);
  }

  // ---------- actions ----------
  let firing = false;
  function fire(code, shooter, idx) {
    const room = Store.getRoom(code);
    const r = room.round;
    if (r.phase !== "battle" || r.turn !== shooter) return;
    if (shotsBy(r, shooter).some((s) => s.cell === idx)) return;
    if (Store.isRemote) {
      // online only the server knows the enemy fleet: it decides hit or miss
      if (firing) return;
      firing = true;
      Store.call(code, "pn_bs_fire", { p_code: code, p_cell: idx }).then(
        (shot) => {
          firing = false;
          if (shot && shot.hit && navigator.vibrate) {
            try {
              navigator.vibrate(60);
            } catch (e) {}
          }
        },
        () => (firing = false)
      );
      return;
    }
    const enemy = other(r, shooter);
    const fleet = fleetOf(room, enemy);
    const cells = shipCells(fleet);
    const hit = !!cells[idx];
    const shot = { by: shooter, cell: idx, hit, at: Date.now() };
    const log = (r.log || []).concat(shot);
    const sunkBefore = new Set(sunkShips(fleet, shotsBy(r, shooter)));
    const sunkNow = sunkShips(fleet, log.filter((s) => s.by === shooter));
    const newlySunk = sunkNow.find((id) => !sunkBefore.has(id));
    if (newlySunk) {
      shot.sunk = newlySunk;
      shot.sunkCells = fleet.ships.find((x) => x.id === newlySunk).cells.slice();
    }
    const won = sunkNow.length === fleet.ships.length;
    Store.patchRoom(code, {
      round: {
        ...r,
        log,
        turn: won ? shooter : hit && r.extraShot ? shooter : enemy,
        phase: won ? "over" : "battle",
        winner: won ? shooter : null,
      },
    });
    if (hit && navigator.vibrate) {
      try {
        navigator.vibrate(60);
      } catch (e) {}
    }
  }

  function maybeStartBattle(code) {
    const room = Store.getRoom(code);
    const r = room && room.round;
    if (!r || r.phase !== "placing") return;
    if (r.players.every((p) => fleetOf(room, p))) {
      Store.patchRoom(code, { round: { ...r, phase: "battle", turn: r.players[Math.floor(Math.random() * 2)] } });
    }
  }

  // ---------- rules ----------
  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    const identity = getIdentity();
    const room = identity && Store.getRoom(identity.code);
    if (!room) return;
    const players = Object.values(room.players).sort((a, b) => a.joinedAt - b.joinedAt);
    let caps = (settings.bsPlayers || []).filter((id) => room.players[id]);
    if (caps.length < 2) {
      players.forEach((p) => {
        if (caps.length < 2 && !caps.includes(p.id)) caps.push(p.id);
      });
    }
    settings.bsPlayers = caps;

    const capCard = el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
      el("div", { class: "field-label" }, [T("rules.captains", "Who are the two captains? (tap two names)")]),
    ]);
    const row = el("div", { class: "bs-choices" }, []);
    players.forEach((p) => {
      const on = caps.includes(p.id);
      row.appendChild(
        el("button", {
          class: "btn" + (on ? "" : " secondary"),
          onclick: () => {
            let c = settings.bsPlayers.slice();
            if (on) c = c.filter((x) => x !== p.id);
            else {
              c.push(p.id);
              if (c.length > 2) c.shift();
            }
            settings.bsPlayers = c;
            rerender();
          },
        }, [p.name])
      );
    });
    capCard.appendChild(row);
    if (players.length < 2) capCard.appendChild(el("p", { class: "center-note" }, [T("rules.needTwo", "You need 2 players for Battleship.")]));
    else if (players.length > 2) capCard.appendChild(el("p", { class: "center-note" }, [T("rules.watchers", "Everyone else watches the battle.")]));
    container.appendChild(capCard);

    const size = settings.bsBoard === "classic" ? "classic" : "quick";
    container.appendChild(
      el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
        el("div", { class: "field-label" }, [T("rules.board", "Board")]),
        el("div", { class: "bs-choices" }, [
          el("button", { class: "btn" + (size === "quick" ? "" : " secondary"), onclick: () => ((settings.bsBoard = "quick"), rerender()) }, [T("rules.quick", "Quick 8×8 · 4 ships")]),
          el("button", { class: "btn" + (size === "classic" ? "" : " secondary"), onclick: () => ((settings.bsBoard = "classic"), rerender()) }, [T("rules.classic", "Classic 10×10 · 5 ships")]),
        ]),
      ])
    );

    const on = !!settings.bsExtraShot;
    const sw = el("div", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", tabindex: "0" }, [el("div", { class: "knob" }, [])]);
    sw.onclick = () => {
      settings.bsExtraShot = !on;
      rerender();
    };
    container.appendChild(
      el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
        el("div", { class: "toggle-row" }, [el("span", {}, [T("rules.extra", "Hit = shoot again")]), sw]),
      ])
    );
  }

  function hostStart(code) {
    const room = Store.getRoom(code);
    const set = SETS[room.settings.bsBoard === "classic" ? "classic" : "quick"];
    const caps = (room.settings.bsPlayers || []).filter((id) => room.players[id]);
    Store.patchRoom(code, {
      gameType: "battleship",
      phase: "playing",
      round: {
        phase: caps.length === 2 ? "placing" : "error",
        gameNo: Date.now(),
        players: caps,
        size: set.size,
        ships: set.ships,
        extraShot: !!room.settings.bsExtraShot,
        turn: null,
        log: [],
        winner: null,
      },
    });
  }

  // ---------- host (shared screen) ----------
  function renderHost(container, room, helpers) {
    container.innerHTML = "";
    const r = room.round;
    if (!r) return;
    if (r.phase === "error") {
      container.appendChild(el("div", { class: "card" }, [el("p", { class: "center-note" }, [T("rules.needTwo", "You need 2 players for Battleship.")])]));
      return;
    }
    if (r.phase === "placing") {
      maybeStartBattle(room.code);
      container.appendChild(el("div", { class: "host-stage", "data-accent": "navy" }, [
        el("p", { class: "center-note", style: "padding:0;" }, [T("host.placingKicker", "Battleship")]),
        el("div", { class: "prompt" }, [T("host.placing", "The captains are hiding their fleets…")]),
      ]));
      container.appendChild(
        el("div", { class: "bs-ready" }, r.players.map((p) =>
          el("div", { class: "card bs-ready-card" + (fleetOf(room, p) ? " done" : "") }, [
            el("strong", {}, [nameOf(room, p)]),
            el("span", {}, [fleetOf(room, p) ? T("host.ready", "Ready ✓") : T("host.notReady", "Placing ships…")]),
          ])
        ))
      );
      return;
    }
    const over = r.phase === "over";
    const stage = el("div", { class: "host-stage", "data-accent": "navy" }, [
      el("p", { class: "center-note", style: "padding:0;" }, [over ? T("host.over", "Battle over") : T("host.battle", "Battle")]),
      el("div", { class: "prompt" }, [
        over ? fmt(T("host.winner", "{name} wins the battle!"), { name: nameOf(room, r.winner) }) : fmt(T("host.turn", "{name} is aiming…"), { name: nameOf(room, r.turn) }),
      ]),
    ]);
    if (over) stage.appendChild(confettiBurst());
    container.appendChild(stage);
    const last = lastShotLine(room);
    if (last && !over) container.appendChild(last);
    const pair = el("div", { class: "bs-pair" }, []);
    r.players.forEach((p) => {
      const enemy = other(r, p);
      pair.appendChild(
        el("div", { class: "bs-side" + (!over && r.turn === enemy ? " under-fire" : "") }, [
          el("div", { class: "bs-side-name" }, [fmt(T("host.fleetOf", "{name}'s waters"), { name: nameOf(room, p) })]),
          board(r, over ? ownInfo(room, p, true) : targetInfo(room, enemy)),
          fleetStatus(room, p),
        ])
      );
    });
    container.appendChild(pair);
  }

  // ---------- player ----------
  function renderPlacing(container, room, pid) {
    const r = room.round;
    const mine = fleetOf(room, pid);
    if (mine) {
      container.appendChild(el("p", { class: "center-note" }, [fmt(T("me.waiting", "Fleet ready. Waiting for {name}…"), { name: nameOf(room, other(r, pid)) })]));
      container.appendChild(board(r, (idx) => ({ cls: shipCells(mine)[idx] ? "ship" : "" })));
      return;
    }
    const d = getDraft(r, pid);
    const used = {};
    Object.entries(d.placed).forEach(([id, cells]) => cells.forEach((c) => (used[c] = id)));
    const rerender = () => {
      container.innerHTML = "";
      renderPlacing(container, Store.getRoom(room.code), pid);
    };

    container.appendChild(el("div", { class: "bs-title" }, [T("me.place", "Hide your fleet")]));
    container.appendChild(el("p", { class: "center-note", style: "padding:0 0 0.4rem;" }, [T("me.placeHint", "Pick a ship, then tap where it starts. Tap a placed ship to pick it up again.")]));
    const chips = el("div", { class: "bs-fleet" }, []);
    r.ships.forEach((s) => {
      chips.appendChild(
        el("button", {
          class: "bs-chip" + (d.selected === s.id ? " selected" : "") + (d.placed[s.id] ? " placed" : ""),
          onclick: () => {
            d.selected = s.id;
            rerender();
          },
        }, [shipName(s.id) + " " + s.len + (d.placed[s.id] ? " ✓" : "")])
      );
    });
    container.appendChild(chips);
    container.appendChild(
      el("div", { class: "bs-tools" }, [
        el("button", { class: "btn secondary", onclick: () => ((d.horizontal = !d.horizontal), rerender()) }, [d.horizontal ? T("me.horizontal", "↔ Horizontal") : T("me.vertical", "↕ Vertical")]),
        el("button", {
          class: "btn secondary",
          onclick: () => {
            d.placed = {};
            randomFleet(r.size, r.ships).forEach((s) => (d.placed[s.id] = s.cells));
            d.selected = null;
            rerender();
          },
        }, [T("me.random", "Random")]),
        el("button", { class: "btn ghost", onclick: () => ((d.placed = {}), (d.selected = r.ships[0].id), rerender()) }, [T("me.clear", "Clear")]),
      ])
    );
    const b = board(r, (idx) => ({
      cls: used[idx] ? "ship" + (used[idx] === d.selected ? " chosen" : "") : "",
      tap: () => {
        if (used[idx]) {
          // pick the ship up again
          const id = used[idx];
          delete d.placed[id];
          d.selected = id;
          return rerender();
        }
        const ship = r.ships.find((s) => s.id === d.selected);
        if (!ship) return;
        const cells = cellsFor(r.size, idx, ship.len, d.horizontal);
        if (!cells || cells.some((c) => used[c] && used[c] !== ship.id)) {
          b.classList.remove("shake");
          void b.offsetWidth;
          b.classList.add("shake");
          return;
        }
        d.placed[ship.id] = cells;
        const next = r.ships.find((s) => !d.placed[s.id]);
        d.selected = next ? next.id : null;
        rerender();
      },
    }));
    container.appendChild(b);
    const allPlaced = r.ships.every((s) => d.placed[s.id]);
    const ready = el("button", {
      class: "btn full",
      onclick: () => {
        if (!allPlaced) return;
        Store.submitResponse(room.code, fleetKey(r), pid, { ships: r.ships.map((s) => ({ id: s.id, cells: d.placed[s.id] })) });
        maybeStartBattle(room.code);
      },
    }, [allPlaced ? T("me.ready", "Ready for battle!") : fmt(T("me.left", "Place {n} more"), { n: r.ships.filter((s) => !d.placed[s.id]).length })]);
    ready.disabled = !allPlaced;
    ready.style.marginTop = "0.8rem";
    container.appendChild(ready);
  }

  function renderBattle(container, room, pid) {
    const r = room.round;
    const enemy = other(r, pid);
    const over = r.phase === "over";
    const myTurn = !over && r.turn === pid;
    let title;
    if (over) title = r.winner === pid ? T("me.win", "Victory! You sank the whole fleet.") : fmt(T("me.lose", "{name} sank your fleet."), { name: nameOf(room, r.winner) });
    else title = myTurn ? T("me.yourTurn", "Your turn: fire!") : fmt(T("me.theirTurn", "{name} is aiming…"), { name: nameOf(room, enemy) });
    container.appendChild(el("div", { class: "bs-title" + (myTurn ? " go" : "") }, [title]));
    if (over && r.winner === pid) container.appendChild(confettiBurst());
    const last = lastShotLine(room);
    if (last && !over) container.appendChild(last);

    container.appendChild(el("div", { class: "field-label", style: "margin-top:0.6rem;" }, [fmt(T("me.enemyWaters", "{name}'s waters"), { name: nameOf(room, enemy) })]));
    const tInfo = over ? ownInfo(room, enemy, true) : targetInfo(room, pid);
    const shot = new Set(shotsBy(r, pid).map((s) => s.cell));
    container.appendChild(
      board(r, (idx) => {
        const info = tInfo(idx);
        if (myTurn && !shot.has(idx)) info.tap = () => fire(room.code, pid, idx);
        return info;
      })
    );
    container.appendChild(fleetStatus(room, enemy));
    container.appendChild(el("div", { class: "field-label", style: "margin-top:0.9rem;" }, [T("me.myWaters", "Your fleet")]));
    container.appendChild(board(r, ownInfo(room, pid, true), { small: true }));
    container.appendChild(fleetStatus(room, pid));
  }

  function renderPlayer(container, room, playerId) {
    container.innerHTML = "";
    const r = room.round;
    if (!r) return;
    if (r.phase === "error") {
      container.appendChild(el("p", { class: "center-note" }, [T("rules.needTwo", "You need 2 players for Battleship.")]));
      return;
    }
    if (!r.players.includes(playerId)) {
      // spectators get the shared-screen view
      return renderHost(container, room);
    }
    if (r.phase === "placing") return renderPlacing(container, room, playerId);
    renderBattle(container, room, playerId);
  }

  Games.battleship = {
    id: "battleship",
    meta: () => ({
      title: T("title", "Battleship"),
      subtitle: T("subtitle", "Two captains, two phones, one winner"),
      difficulty: T("difficulty", "Blue run"),
      markerColor: "navy",
    }),
    hostStart,
    renderRules,
    renderHost,
    renderPlayer,
    _test: { cellsFor, randomFleet, sunkShips, fire, SETS },
  };
})();
