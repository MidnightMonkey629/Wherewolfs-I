/*
 * Bar kit - shared pieces for the one-phone bar games (Kings Cup, Higher
 * or Lower, Quick Draw, Perfect Ten, Avalanche Memory).
 *
 * These games run entirely on the host's phone, like Finger Roulette:
 * the phone lies on the table or goes round, nothing is synced. Other
 * phones in the room just see which game is being played.
 *
 * Shared settings (room.settings, set on each game's rules screen):
 *   barPlayers  [name]            who is playing (defaults to the room)
 *   barPenalty  "sip"|"shot"|"forfeit"   what losing means
 */

(function () {
  const FORFEITS = [
    "Do 10 squats.",
    "Talk in a robot voice until your next turn.",
    "Sing the chorus of a song the group picks.",
    "Hold a plank for 20 seconds.",
    "Do your best ski-instructor warm-up for the group.",
    "Let the group give you a nickname for the rest of the game.",
    "Do your best yodel.",
    "Give everyone a compliment, one sentence each.",
    "Speak with an accent the group picks until your next turn.",
    "Do 5 push-ups.",
    "Stand on one leg until your next turn.",
    "Do the chicken dance.",
    "Tell a joke. No laughs? Tell another one.",
    "Act out your last wipeout in slow motion.",
    "Wear your jacket inside out until the next round.",
    "Do 15 jumping jacks.",
    "Make the group laugh within 30 seconds.",
    "Say the alphabet backwards as fast as you can.",
    "Give a 20-second weather forecast like a TV presenter.",
    "Do an interpretive dance of a black run.",
    "Keep your hands on your head until your next turn.",
    "Do your best penguin walk around the table.",
    "Speak only in questions until your next turn.",
    "Do a 20-second catwalk show.",
    "Let the player on your left pick your next (soft) drink.",
    "Do your best evil villain laugh.",
    "Hum a song until someone guesses it.",
    "Shout \"fresh powder!\" as loud as you can.",
    "Do a heel-click jump.",
    "Narrate the next minute like a nature documentary.",
  ];

  const S = (game, key, fallback) => {
    const path = "games." + game + "." + key;
    const v = t(path);
    return v === path ? fallback : v;
  };
  const K = (key, fallback) => S("bar", key, fallback);
  const fmt = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));

  function randInt(n) {
    const limit = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do {
      crypto.getRandomValues(buf);
    } while (buf[0] >= limit);
    return buf[0] % n;
  }
  function shuffle(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const forfeit = () => FORFEITS[randInt(FORFEITS.length)];

  // ---------- settings ----------
  function currentRoom() {
    const id = typeof getIdentity === "function" ? getIdentity() : null;
    return id && id.code ? Store.getRoom(id.code) : null;
  }
  function roomNames(room) {
    return Object.values((room && room.players) || {})
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))
      .map((p) => p.name);
  }
  function players(settings, room) {
    const list = Array.isArray(settings && settings.barPlayers) ? settings.barPlayers.filter(Boolean) : null;
    return list && list.length ? list : roomNames(room || currentRoom());
  }
  const penaltyMode = (settings) => (["sip", "shot", "forfeit"].includes(settings && settings.barPenalty) ? settings.barPenalty : "sip");

  // "Ann drinks 2 sips" / "Ann takes a shot" / "Ann does a forfeit"
  function penaltyLine(settings, name, sips) {
    const mode = penaltyMode(settings);
    const n = Math.max(1, Math.min(10, sips || 1));
    if (mode === "shot") return fmt(K("pen.shot", "{name} takes a shot"), { name });
    if (mode === "forfeit") return fmt(K("pen.forfeit", "{name} does a forfeit"), { name });
    return fmt(n === 1 ? K("pen.sip1", "{name} drinks 1 sip") : K("pen.sips", "{name} drinks {n} sips"), { name, n });
  }
  // the verb on its own, for card rules: "drinks" / "takes a shot" / "does a forfeit"
  function penaltyVerb(settings) {
    const mode = penaltyMode(settings);
    if (mode === "shot") return K("verb.shot", "takes a shot");
    if (mode === "forfeit") return K("verb.forfeit", "does a forfeit");
    return K("verb.sip", "drinks");
  }
  // a block that says who loses, with a forfeit idea in forfeit mode
  function penaltyCard(settings, name, sips) {
    const mode = penaltyMode(settings);
    return el("div", { class: "bar-penalty" }, [
      el("div", { class: "bar-penalty-line" }, [penaltyLine(settings, name, sips)]),
      mode === "forfeit" ? el("div", { class: "bar-penalty-idea" }, [forfeit()]) : null,
    ]);
  }

  // ---------- rules screen pieces ----------
  function choiceRow(label, options, value, onPick) {
    return el("div", { class: "card", style: "margin-bottom:0.75rem;" }, [
      el("div", { class: "field-label" }, [label]),
      el(
        "div",
        { class: "fr-choices" },
        options.map(([val, text]) => el("button", { class: "btn" + (val === value ? "" : " secondary"), onclick: () => onPick(val) }, [text]))
      ),
    ]);
  }

  // who plays + what losing means; opts.min = fewest players
  function setupRules(container, settings, rerender, opts) {
    opts = opts || {};
    const min = opts.min || 2;
    if (!Array.isArray(settings.barPlayers) || !settings.barPlayers.length) settings.barPlayers = roomNames(currentRoom());
    const names = settings.barPlayers;

    if (opts.players !== false) {
      const card = el("div", { class: "card stack", style: "margin-bottom:0.75rem;" }, [
        el("div", { class: "field-label" }, [fmt(K("players", "Who's playing? ({n})"), { n: names.length })]),
      ]);
      const chips = el("div", { class: "wheel-chips" }, []);
      names.forEach((n, i) =>
        chips.appendChild(
          el("span", { class: "wheel-chip" }, [
            n,
            el("button", {
              class: "wheel-chip-x",
              "aria-label": K("remove", "Remove") + " " + n,
              onclick: () => {
                names.splice(i, 1);
                rerender();
              },
            }, ["✕"]),
          ])
        )
      );
      if (!names.length) chips.appendChild(el("p", { class: "center-note" }, [K("noPlayers", "Add the names of everyone at the table.")]));
      card.appendChild(chips);
      const input = el("input", { type: "text", maxlength: "20", placeholder: K("addName", "Add a name…") }, []);
      const add = () => {
        const v = input.value.trim().slice(0, 20);
        if (!v || names.length >= 16) return;
        names.push(v);
        rerender();
        setTimeout(() => {
          const again = document.querySelector(".bar-add input");
          if (again) again.focus();
        }, 0);
      };
      input.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), add()));
      card.appendChild(el("div", { class: "wheel-add bar-add" }, [input, el("button", { class: "btn secondary", onclick: add }, [K("add", "Add")])]));
      const fromRoom = roomNames(currentRoom());
      if (fromRoom.length)
        card.appendChild(
          el("button", {
            class: "btn ghost",
            onclick: () => {
              settings.barPlayers = fromRoom.slice(0, 16);
              rerender();
            },
          }, [K("useRoom", "Use the names in this room")])
        );
      if (names.length < min) card.appendChild(el("p", { class: "center-note" }, [fmt(K("needMin", "You need at least {n} players."), { n: min })]));
      container.appendChild(card);
    }

    container.appendChild(
      choiceRow(K("penalty", "Who loses…"), [["sip", K("penSip", "Drinks sips")], ["shot", K("penShot", "Takes a shot")], ["forfeit", K("penForfeit", "Does a forfeit")]], penaltyMode(settings), (v) => {
        settings.barPenalty = v;
        rerender();
      })
    );
    container.appendChild(el("p", { class: "center-note" }, [K("responsible", "Forfeit mode needs no alcohol at all. Water counts as a drink too: look after each other.")]));
  }

  // ---------- the live stage (kept across room redraws) ----------
  // Each game keeps one stage element per device and repaints it itself.
  const stages = {};
  function stage(gameId, container, room, init) {
    let s = stages[gameId];
    const key = room.code + ":" + (room.round && room.round.startedAt);
    if (!s || s.key !== key) {
      if (s && s.dispose) s.dispose();
      s = stages[gameId] = { key, wrap: el("div", { class: "bar-stage" }, []), code: room.code, settings: { ...(room.settings || {}) } };
      init(s);
    }
    container.innerHTML = "";
    container.appendChild(s.wrap);
    return s;
  }
  function dropStage(gameId) {
    const s = stages[gameId];
    if (s && s.dispose) s.dispose();
    delete stages[gameId];
  }

  // Back to the menu / to this game's settings
  function bottomBar(code, gameId) {
    const leave = (toSettings) => {
      dropStage(gameId);
      configuringGameId = toSettings ? gameId : null;
      if (toSettings) pendingSettings = { ...Store.getRoom(code).settings };
      Store.patchRoom(code, { phase: "lobby", gameType: null, round: null });
      render();
    };
    return el("div", { class: "bar-bottom" }, [
      el("button", { class: "btn ghost", onclick: () => leave(false) }, ["← " + K("back", "Menu")]),
      el("button", { class: "btn ghost", onclick: () => leave(true) }, [K("settings", "Settings")]),
    ]);
  }

  // what other phones in the room see
  function renderElsewhere(container, room, title) {
    container.innerHTML = "";
    container.appendChild(
      el("div", { class: "card stack", style: "text-align:center;" }, [
        el("h2", {}, [title]),
        el("p", { class: "center-note" }, [K("elsewhere", "This game is played on the host's phone. Gather round!")]),
      ])
    );
  }

  // ---------- cards ----------
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const SUITS = [
    { s: "♠", red: false },
    { s: "♥", red: true },
    { s: "♦", red: true },
    { s: "♣", red: false },
  ];
  function deck() {
    const d = [];
    SUITS.forEach((su, si) => RANKS.forEach((r, ri) => d.push({ rank: r, value: ri + 1, suit: su.s, red: su.red, id: si * 13 + ri })));
    return shuffle(d);
  }
  function cardFace(c, big) {
    return el("div", { class: "bar-card" + (c.red ? " red" : "") + (big ? " big" : ""), "aria-label": c.rank + " " + c.suit }, [
      el("span", { class: "bar-card-corner" }, [c.rank + c.suit]),
      el("span", { class: "bar-card-mid" }, [c.suit]),
      el("span", { class: "bar-card-rank" }, [c.rank]),
    ]);
  }
  function cardBack(big) {
    return el("div", { class: "bar-card back" + (big ? " big" : "") }, [el("span", { class: "bar-card-mid" }, ["❄"])]);
  }

  // ---------- small sounds ----------
  let ctx = null;
  function audio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }
  function beep(freq, ms, type, vol) {
    const c = audio();
    if (!c) return;
    const t0 = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.12, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + ms / 1000 + 0.05);
  }
  function buzz(pattern) {
    try {
      if (navigator.vibrate) navigator.vibrate(pattern);
    } catch (e) {}
  }

  // iPhone asks once for the motion sensor; call this from a tap
  function motionPermission() {
    const req = (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission) || null;
    if (!("DeviceOrientationEvent" in window)) return Promise.resolve(false);
    if (!req) return Promise.resolve(true);
    return req.call(DeviceOrientationEvent).then((r) => r === "granted").catch(() => false);
  }

  // big two-player arena: top half upside down for the player across the table
  function duelHalves(names, onDown) {
    return [0, 1].map((side) => {
      const h = el("div", { class: "qd-half side-" + side, role: "button", "aria-label": names[side] }, [
        el("div", { class: "qd-name" }, [names[side]]),
        el("div", { class: "qd-label" }, [""]),
      ]);
      h.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        onDown(side, h);
      });
      return h;
    });
  }

  window.BarKit = {
    motionPermission, duelHalves,
    S, K, fmt, randInt, shuffle, forfeit, players, penaltyMode, penaltyLine, penaltyVerb, penaltyCard,
    choiceRow, setupRules, stage, dropStage, bottomBar, renderElsewhere, deck, cardFace, cardBack, beep, buzz, audio,
  };
})();
