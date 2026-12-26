/*
 * App: routing + screens that are the same for every game (landing,
 * lobby, scoreboard, the little "dev switcher" used for solo testing
 * before real multi-device sync exists).
 *
 * Game module contract (see js/game-*.js):
 *   id        - "quiz" | "weirdfact" | "nhie" | "ttal" | "madlibs" | "spicynhie" | "bomb" | "draw" | "blame"
 *   meta      - { title, subtitle, difficultyKey, markerColor }
 *   hostStart(code)                              - host picked this game
 *   renderHost(el, room, helpers)                - draw host screen
 *   renderPlayer(el, room, playerId, helpers)     - draw player screen
 *   cleanup()  (optional)                        - called when the host leaves
 *                                                   this game via "End game",
 *                                                   so a game that runs its own
 *                                                   timers/audio (e.g. the bomb)
 *                                                   can tear them down
 *   renderRules(el, settings, rerender) (optional) - a game that has worthwhile
 *                                                   pre-game house rules draws
 *                                                   them into `el`; `settings` is
 *                                                   a plain draft object the game
 *                                                   mutates directly (merged into
 *                                                   room.settings only once the
 *                                                   host taps "Start"), `rerender`
 *                                                   redraws this screen after a
 *                                                   toggle changes. Games without
 *                                                   anything worth configuring
 *                                                   simply omit this and start
 *                                                   immediately, as before.
 *
 * Pre-game rules screen: clicking a game's plank in the lobby only starts
 * it immediately if the game has no renderRules. Otherwise the host sees a
 * small "set the rules" screen first (held as the module-level
 * `configuringGameId` / `pendingSettings` below - never written to the
 * Store, so nothing is synced to players until the host actually taps
 * "Start"), and hostStart() only fires once the chosen settings have been
 * merged into room.settings.
 *
 * helpers passed to both render functions:
 *   nextStep()         - advance to the next phase/round (host only calls this)
 *   endGame()          - back to lobby, game cleared
 *   submit(value)      - player submits their answer for the current round
 *
 * window.__pisteNightSuspendRender - any game module may set this true
 *   while it's mid-way through something that must not be interrupted
 *   by a full screen rebuild (e.g. game-draw.js, mid-stroke on its
 *   canvas); the render loop below checks it before rebuilding. Always
 *   set it back to false as soon as the uninterruptible bit is done -
 *   a game module that forgets would freeze this tab's own sync.
 */

// `Games` is declared in index.html (loaded before this file and before
// the game-*.js files, which each add themselves to it: Games.quiz = ...).

const root = document.getElementById("app");

// Who this tab is in which room. Online it is kept in localStorage, so a
// closed tab or a phone that dropped the page comes straight back into
// its spot; offline (this device only) and in test mode each tab is its
// own player, so it lives in sessionStorage.
function identityStorage() {
  const dev = (() => {
    try {
      return sessionStorage.getItem("pisteNight.dev") === "1";
    } catch (e) {
      return false;
    }
  })();
  return Store.isRemote && !dev ? localStorage : sessionStorage;
}

function getIdentity() {
  try {
    return JSON.parse(identityStorage().getItem("pisteNight.identity"));
  } catch (e) {
    return null;
  }
}

function setIdentity(identity) {
  try {
    identityStorage().setItem("pisteNight.identity", JSON.stringify(identity));
  } catch (e) {}
}

function clearIdentity() {
  try {
    identityStorage().removeItem("pisteNight.identity");
  } catch (e) {}
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "html") node.innerHTML = v;
      else if (k.startsWith("on") && typeof v === "function")
        node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
  }
  (children || []).forEach((c) => {
    if (c == null) return;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return node;
}

// The "Testing this alone?" bar is hidden unless switched on for this
// tab by tapping the Piste Night logo 5 times in a row.
function devMode() {
  return sessionStorage.getItem("pisteNight.dev") === "1";
}
let logoTaps = { n: 0, at: 0 };
function onLogoTap() {
  const now = Date.now();
  logoTaps = now - logoTaps.at < 600 ? { n: logoTaps.n + 1, at: now } : { n: 1, at: now };
  if (logoTaps.n >= 5) {
    logoTaps = { n: 0, at: 0 };
    sessionStorage.setItem("pisteNight.dev", devMode() ? "0" : "1");
    // online, test mode also gives this tab its own sign-in: start afresh
    if (Store.isRemote) location.reload();
    else render();
  }
}

// helpGameId: during a game, a small "?" next to the room code opens the
// explanation of that game (players' phones and the host who plays along)
function liftPass(codeText, helpGameId) {
  return el("div", { class: "lift-pass" }, [
    el("div", { class: "brand", onclick: onLogoTap }, [
      el("div", { class: "name" }, [t("appName")]),
      el("div", { class: "tagline" }, [t("tagline")]),
    ]),
    el("div", { class: "lift-pass-right" }, [
      helpGameId && HELP[helpGameId]
        ? el("button", { class: "help-btn", "aria-label": t("help.open"), onclick: () => showHelp(helpGameId) }, ["?"])
        : null,
      codeText ? el("div", { class: "code" }, [codeText]) : null,
    ]),
  ]);
}

// ---------- How to play ----------
// One short explanation per game (data/help-en.json): goal, how a round
// goes, points, players & duration, a tip. Opened from the "?" on each
// game in the menu, and from the "?" at the top of a phone during a game.
let HELP = {};
trackLoad(fetch("data/help-en.json").then(jsonOrThrow).then((d) => (HELP = d)));

function showHelp(gameId) {
  const h = HELP[gameId];
  const game = Games[gameId];
  if (!h || !game) return;
  const close = () => sheet.remove();
  const sheet = el("div", { class: "help-overlay", role: "dialog", "aria-modal": "true", onclick: (e) => e.target === sheet && close() }, [
    el("div", { class: "help-sheet" }, [
      el("div", { class: "help-head" }, [
        el("h2", {}, [game.meta().title]),
        el("button", { class: "help-close", "aria-label": t("common.close"), onclick: close }, ["✕"]),
      ]),
      el("p", { class: "help-goal" }, [h.goal]),
      el("h3", {}, [t("help.howItGoes")]),
      el("ol", { class: "help-steps" }, h.steps.map((st) => el("li", {}, [st]))),
      el("h3", {}, [t("help.points")]),
      el("p", {}, [h.points]),
      el("p", { class: "help-meta" }, [h.players]),
      h.tip ? el("p", { class: "help-tip" }, [t("help.tip") + " " + h.tip]) : null,
    ]),
  ]);
  document.body.appendChild(sheet);
  sheet.querySelector(".help-close").focus();
  sheet.addEventListener("keydown", (e) => e.key === "Escape" && close());
}

// Published pages run inside a sandboxed frame that does not allow them
// to pop open new browser tabs/windows on their own, in any browser - so
// window.open() silently does nothing here. Instead, every "give someone
// this room" moment (testing solo, or the real host inviting people)
// hands over a link as text to copy and paste, which always works.
function buildJoinLink(code) {
  const url = new URL(location.href);
  url.searchParams.set("autojoin", code);
  return url.toString();
}

function copyableLink(linkStr) {
  const input = el("input", {
    type: "text",
    readonly: "readonly",
    value: linkStr,
    style: "flex:1;min-width:180px;font-size:0.72rem;padding:0.4rem 0.6rem;",
    onclick: (e) => e.target.select(),
  });
  const copyBtn = el("button", {
    class: "btn secondary",
    style: "padding:0.4rem 0.8rem;font-size:0.8rem;",
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(linkStr);
        copyBtn.textContent = t("common.copied");
        setTimeout(() => (copyBtn.textContent = t("common.copyLink")), 1500);
      } catch (e) {
        input.focus();
        input.select();
      }
    },
  }, [t("common.copyLink")]);
  return el("div", { style: "display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;" }, [input, copyBtn]);
}

function devSwitcher(identity) {
  if (!devMode()) return document.createComment("dev bar off");
  const bar = el("div", { class: "dev-switcher" }, [
    el("span", { class: "label" }, [t("dev.title")]),
  ]);
  if (identity && identity.code) {
    bar.appendChild(el("span", { style: "color:var(--snow-dim);" }, [t("dev.hint")]));
    bar.appendChild(copyableLink(buildJoinLink(identity.code)));
  }
  bar.appendChild(
    el("button", {
      onclick: () => {
        clearIdentity();
        render();
      },
    }, [t("dev.reset")])
  );
  return bar;
}

// One join form, used on the landing page, the invite link and the
// host's "Play here". Empty names are refused; a name that is already in
// the room asks "Is that you?" so someone whose tab was closed can take
// their own spot (and points) back instead of joining twice.
function joinForm({ code, getCode, role, buttonLabel, buttonClass, onJoined }) {
  const nameInput = el("input", { type: "text", maxlength: "24", placeholder: t("lobby.yourName"), "data-keep": "join-name" });
  const error = el("div", { class: "form-error" }, []);
  const ask = el("div", {}, []);
  const button = el("button", { class: buttonClass || "btn full" }, [buttonLabel]);
  let busy = false;
  const finish = (playerId) => {
    setIdentity(role === "host" ? { role: "host", code: getCode(), playerId } : { role: "player", code: getCode(), playerId });
    if (onJoined) onJoined();
    render();
  };
  const setBusy = (on) => {
    busy = on;
    button.disabled = on;
  };
  const finishClaim = async (playerId) => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await Store.claimPlayer(getCode(), playerId);
      if (!ok) throw new Error("gone");
      finish(playerId);
    } catch (e) {
      setBusy(false);
      error.textContent = t("landing.joinError");
    }
  };
  const submit = async () => {
    if (busy) return;
    error.textContent = "";
    ask.innerHTML = "";
    const roomCode = getCode();
    const name = nameInput.value.trim();
    if (!name) {
      error.textContent = t("landing.nameMissing");
      nameInput.focus();
      return;
    }
    setBusy(true);
    let info;
    try {
      info = await Store.lookup(roomCode);
    } catch (e) {
      info = null;
    }
    setBusy(false);
    if (!info || !info.exists) {
      error.textContent = info ? t("landing.joinError") : t("common.offline");
      return;
    }
    const want = name.toLowerCase();
    const existing = info.players.find((p) => p.name.trim().toLowerCase() === want);
    if (existing) {
      ask.appendChild(
        el("div", { class: "card stack name-taken" }, [
          el("p", { style: "margin:0;" }, [t("landing.nameTaken").replace("{name}", existing.name)]),
          el("div", { class: "row-buttons" }, [
            el("button", { class: "btn", onclick: () => finishClaim(existing.id) }, [t("landing.thatsMe")]),
            el("button", {
              class: "btn secondary",
              onclick: () => {
                ask.innerHTML = "";
                nameInput.value = "";
                nameInput.focus();
              },
            }, [t("landing.otherName")]),
          ]),
        ])
      );
      return;
    }
    setBusy(true);
    let playerId = null;
    try {
      playerId = await Store.joinRoom(roomCode, name);
    } catch (e) {
      playerId = null;
    }
    if (!playerId) {
      setBusy(false);
      error.textContent = t("landing.joinError");
      return;
    }
    finish(playerId);
  };
  button.addEventListener("click", submit);
  nameInput.addEventListener("keydown", (e) => e.key === "Enter" && submit());
  return { nameInput, error, ask, button };
}

function playAlongCard(code) {
  const identity = getIdentity();
  const room = Store.getRoom(code);
  const me = identity && identity.playerId && room && room.players[identity.playerId];
  if (me) {
    return el("div", { class: "card stack" }, [
      el("h2", {}, [t("lobby.playTooTitle")]),
      el("p", { class: "center-note", style: "padding:0;" }, [t("lobby.playingAs").replace("{name}", me.name)]),
      el("button", {
        class: "btn ghost",
        onclick: () => {
          Store.removePlayer(code, identity.playerId);
          setIdentity({ role: "host", code });
          render();
        },
      }, [t("lobby.stopPlayingHere")]),
    ]);
  }
  const form = joinForm({ getCode: () => code, role: "host", buttonLabel: t("lobby.playHere"), buttonClass: "btn" });
  return el("div", { class: "card stack" }, [
    el("h2", {}, [t("lobby.playTooTitle")]),
    el("p", { class: "center-note", style: "padding:0;" }, [t("lobby.playHereHint")]),
    el("div", { class: "play-here" }, [form.nameInput, form.button]),
    form.error,
    form.ask,
    el("p", { class: "center-note", style: "padding:0.4rem 0 0;" }, [t("lobby.playTooHint")]),
    copyableLink(buildJoinLink(code)),
  ]);
}

function autoAdvanceControl(room) {
  const on = room.settings.autoAdvance !== false;
  const sw = el("div", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", tabindex: "0" }, [
    el("div", { class: "knob" }, []),
  ]);
  sw.onclick = () => {
    Store.patchRoom(room.code, { settings: { ...room.settings, autoAdvance: !on } });
    render();
  };
  return el("div", { class: "card" }, [
    el("div", { class: "toggle-row" }, [el("span", {}, [t("lobby.autoAdvance")]), sw]),
    el("p", { class: "center-note", style: "padding:0.3rem 0 0;text-align:left;" }, [t("lobby.autoAdvanceHint")]),
  ]);
}

function timerControl(room) {
  const options = [0, 10, 20, 30, 45, 60];
  return el("div", { class: "card" }, [
    el("div", { class: "field-label" }, [t("lobby.timerLabel")]),
    el(
      "div",
      { style: "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;" },
      options.map((secs) => {
        const active = (room.settings.timerSeconds || 0) === secs;
        return el("button", {
          class: "btn" + (active ? "" : " secondary"),
          style: "padding:0.5rem 0.8rem;font-size:0.85rem;",
          onclick: () => {
            Store.patchRoom(room.code, {
              settings: { ...room.settings, timerSeconds: secs || null },
            });
            render();
          },
        }, [secs === 0 ? t("lobby.timerOff") : secs + "s"]);
      })
    ),
  ]);
}

// Shared countdown bar used by every timed round (quiz answering,
// weird-fact writing/voting, NHIE voting). Only one of these ever runs
// at a time in a given browser tab, so a single tracked interval is
// enough to make sure the previous bar's timer is always cleared
// before a new one starts - otherwise every re-render (e.g. each time
// another player submits) would quietly leave another interval running
// in the background.
//
// `onExpire`, if given, fires exactly once, the moment the bar hits
// zero - "tijd is tijd": the chosen round length is the real deadline,
// not just a visual hint the host still has to act on. Only renderHost
// call sites wire this in (never renderPlayer), since only the host
// may call helpers.nextStep; it should perform the same transition the
// phase's manual "Reveal"/"Start voting" button already does, so time
// running out and the host tapping the button lead to the same place.
// Phases where that button stays disabled pending required data (e.g.
// ttal's "writing" step, waiting on the subject's own statements) don't
// wire onExpire in at all - there's nothing meaningful to reveal yet.
//
// `rider` picks which little icon rides the cable - "gondola" (the
// default), "skier" (now a snowflake) or "snowboarder" (now a mountain) -
// purely cosmetic variety per game, keyed off TIMER_RIDERS below. Every
// rider is drawn with currentColor so the existing urgent-red colour
// swap (.timer-bar.urgent .cabin) keeps working regardless of which one
// is showing. The keys stay "skier"/"snowboarder" even though the icons
// changed, so the per-game wiring in each game-*.js file doesn't need
// to change too.
// Every running timer bar. A host who plays along renders the shared
// screen (hidden) and their own player view in one go, so two bars can
// run at the same time; all are cleared before each full redraw.
let activeTimerIntervals = [];
function clearTimerBars() {
  activeTimerIntervals.forEach(clearInterval);
  activeTimerIntervals = [];
}

const TIMER_RIDERS = {
  gondola:
    '<svg viewBox="0 0 24 24"><rect x="10.5" y="2.5" width="3" height="5" rx="1" fill="currentColor"/>' +
    '<rect x="3" y="7" width="18" height="13" rx="4" fill="currentColor"/>' +
    '<rect x="7.5" y="10" width="9" height="6.5" rx="1.5" fill="var(--night)" opacity="0.55"/></svg>',
  // The little skier and snowboarder figures never quite read as a person
  // at this size, especially under some phones' forced dark mode - so
  // "skier" is now a snowflake (three crossing bars through the centre,
  // plus a short branch tick at each of the 6 tips) and "snowboarder" is
  // now a little snow-capped mountain (two overlapping filled triangles
  // plus a lighter cap). Both are built entirely from filled shapes
  // (fill="currentColor"/"var(--snow)"), same reasoning as the gondola:
  // stroke-only shapes can wash out under forced dark mode.
  skier:
    '<svg viewBox="0 0 24 24">' +
    '<rect x="3.40" y="11.15" width="17.20" height="1.70" rx="0.85" fill="currentColor" transform="rotate(0.0 3.40 12.00)"/>' +
    '<rect x="7.70" y="3.70" width="17.20" height="1.70" rx="0.85" fill="currentColor" transform="rotate(60.0 7.70 4.55)"/>' +
    '<rect x="16.30" y="3.70" width="17.20" height="1.70" rx="0.85" fill="currentColor" transform="rotate(120.0 16.30 4.55)"/>' +
    '<rect x="19.85" y="10.29" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(55.0 19.85 10.94)"/>' +
    '<rect x="4.15" y="12.41" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(-125.0 4.15 13.06)"/>' +
    '<rect x="16.85" y="17.62" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(115.0 16.85 18.27)"/>' +
    '<rect x="7.15" y="5.08" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(-65.0 7.15 5.73)"/>' +
    '<rect x="9.00" y="18.68" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(175.0 9.00 19.33)"/>' +
    '<rect x="15.00" y="4.02" width="2.60" height="1.30" rx="0.65" fill="currentColor" transform="rotate(-5.0 15.00 4.67)"/>' +
    '</svg>',
  snowboarder:
    '<svg viewBox="0 0 24 24">' +
    '<polygon points="16,7 9,20 23,20" fill="currentColor" opacity="0.55"/>' +
    '<polygon points="9,3 1,20 18,20" fill="currentColor"/>' +
    '<polygon points="9,3 6,9 12,9" fill="var(--snow)" opacity="0.85"/>' +
    '</svg>',
};

const expiredTimers = new Set();
function renderTimerBar(container, startedAt, seconds, onExpire, rider) {
  if (!seconds || !startedAt) return;
  // A little figure riding a dashed cable/piste from left (just started)
  // to right (time's up), instead of a bar quietly draining - see the
  // matching .timer-bar CSS for the cable/cabin/urgent-shake rules.
  const riderKey = TIMER_RIDERS[rider] ? rider : "gondola";
  const cabin = el("div", { class: "cabin", "data-rider": riderKey, html: TIMER_RIDERS[riderKey] }, []);
  const fill = el("div", { class: "fill" }, []);
  const wrap = el("div", { class: "timer-bar" }, [el("div", { class: "cable" }, []), fill, cabin]);
  container.appendChild(wrap);
  let timeUpShown = false;
  const URGENT_SECONDS = 3;

  function tick() {
    const elapsed = (Date.now() - startedAt) / 1000;
    const remaining = seconds - elapsed;
    const pct = Math.max(0, Math.min(1, 1 - elapsed / seconds));
    const elapsedPct = (1 - pct) * 100;
    fill.style.width = elapsedPct + "%";
    cabin.style.left = elapsedPct + "%";
    wrap.classList.toggle("urgent", remaining <= URGENT_SECONDS && remaining > 0);
    if (pct <= 0 && !timeUpShown) {
      timeUpShown = true;
      clearInterval(handle);
      wrap.classList.remove("urgent");
      cabin.classList.add("arrived");
      container.appendChild(el("p", { class: "center-note" }, [t("common.timeUp")]));
      // run the time-up step once per timer (the same timer is drawn again
      // on every redraw), and after this redraw has finished rather than in
      // the middle of it
      const key = startedAt + ":" + seconds;
      if (onExpire && !expiredTimers.has(key)) {
        expiredTimers.add(key);
        setTimeout(() => {
          // the screen was redrawn meanwhile: the fresh timer bar decides
          if (!wrap.isConnected) return expiredTimers.delete(key);
          onExpire();
        }, 0);
      }
    }
  }
  let handle = null;
  tick();
  if (!timeUpShown) {
    handle = setInterval(tick, 250);
    activeTimerIntervals.push(handle);
  }
}

// ---------- Landing ----------

function renderLanding() {
  root.innerHTML = "";
  root.appendChild(
    el("div", { class: "app-shell" }, [
      liftPass(null),
      el("h1", {}, [t("appName")]),
      el("div", { class: "landing-choice" }, [
        el("button", {
          class: "btn full",
          onclick: async (e) => {
            const btn = e.currentTarget;
            if (btn.disabled) return;
            btn.disabled = true;
            try {
              const code = await Store.createRoom(defaultSettings());
              setIdentity({ role: "host", code });
              render();
            } catch (err) {
              btn.disabled = false;
              window.dispatchEvent(new CustomEvent("pisteNight:sync-error", { detail: err }));
            }
          },
        }, [t("landing.hostButton")]),
        landingJoinCard(),
      ]),
    ])
  );
}

// starting settings of a new room (same as the offline store's)
function defaultSettings() {
  return { drinkMode: true, timerSeconds: 20, bombTickStyle: "constant", drawSeconds: 80 };
}

function landingJoinCard() {
  const codeInput = el("input", { type: "text", id: "join-code", maxlength: "4", placeholder: "ABCD", "data-keep": "join-code" });
  const form = joinForm({
    getCode: () => codeInput.value.trim().toUpperCase(),
    role: "player",
    buttonLabel: t("landing.joinSubmit"),
    buttonClass: "btn secondary full",
  });
  return el("div", { class: "card stack" }, [
    el("div", {}, [el("span", { class: "field-label" }, [t("landing.joinCodeLabel")]), codeInput]),
    el("div", {}, [el("span", { class: "field-label" }, [t("landing.joinNameLabel")]), form.nameInput]),
    form.error,
    form.ask,
    form.button,
  ]);
}

// ---------- Host view ----------

// Which game (if any) the host is currently setting pre-game rules for,
// and the draft settings being built up - both local to this tab only,
// never written to the Store until "Start" is tapped (see header comment).
let configuringGameId = null;
let pendingSettings = {};

function renderHostLobby(room) {
  const code = room.code;
  if (configuringGameId && Games[configuringGameId]) {
    renderGameRulesScreen(room);
    return;
  }
  const playerEls =
    Object.values(room.players).length === 0
      ? [el("p", { class: "center-note" }, [t("lobby.noPlayers")])]
      : Object.values(room.players).map((p) => removableChip(room, p.id));

  root.innerHTML = "";
  const shell = el("div", { class: "app-shell host-shell" }, [
    liftPass(code),
    resultsCard(room),
    el("div", { class: "card stack" }, [
      el("h2", {}, [t("lobby.players") + ` (${Object.values(room.players).length})`]),
      el("div", { class: "player-list" }, playerEls),
      el("p", { class: "center-note", style: "padding:0.5rem 0 0;" }, [t("lobby.hostHint")]),
    ]),
    playAlongCard(code),
    timerControl(room),
    autoAdvanceControl(room),
    el("h2", {}, [t("lobby.chooseGame")]),
    trailBoard(code),
  ]);
  root.appendChild(shell);
  root.appendChild(devSwitcher({ code }));
}

// ---------- Removing players ----------
// Tapping a name arms it ("Remove Anna?"), a second tap within a few
// seconds removes them. Used in the lobby and on the "Waiting for" line.
let armedRemove = { id: null, at: 0 };
function removableChip(room, playerId, extraClass) {
  const p = room.players[playerId];
  if (!p) return null;
  const armed = armedRemove.id === playerId && Date.now() - armedRemove.at < 4000;
  return el("button", {
    class: "chip chip-remove" + (armed ? " armed" : "") + (extraClass ? " " + extraClass : ""),
    onclick: () => {
      if (armed) {
        armedRemove = { id: null, at: 0 };
        Store.removePlayer(room.code, playerId);
      } else {
        armedRemove = { id: playerId, at: Date.now() };
        setTimeout(() => {
          if (armedRemove.id === playerId) {
            armedRemove = { id: null, at: 0 };
            render();
          }
        }, 4000);
      }
      render();
    },
  }, [armed ? t("lobby.removeConfirm").replace("{name}", p.name) : p.name + " ✕"]);
}

// "Waiting for: Anna · Tom" under the shared screen, for games that say
// who they're still waiting on (game.waitingFor). Tap a name to remove
// someone who left.
function waitingLine(room, game) {
  if (!game || !game.waitingFor) return null;
  let ids = [];
  try {
    ids = game.waitingFor(room) || [];
  } catch (e) {
    ids = [];
  }
  if (!ids.length) return null;
  return el("div", { class: "waiting-line" }, [
    el("span", { class: "waiting-label" }, [t("host.waitingFor")]),
    ...ids.map((id) => removableChip(room, id, "small")),
  ]);
}

// ---------- Sweep bonus ----------
// In the write-and-vote games, an answer that gets the vote of every
// other player in the room (at least 2 of them) earns a bonus on top of
// its normal points. Worked out once, when the votes are revealed.
const SWEEP_BONUS = 100;
function sweepOf(room, counts) {
  const others = Object.keys(room.players).length - 1;
  if (others < 2) return null;
  const hit = Object.entries(counts).find(([pid, n]) => room.players[pid] && n >= others);
  return hit ? hit[0] : null;
}
function sweepBadge() {
  return el("div", { class: "sweep-badge" }, [t("common.sweep").replace("{n}", SWEEP_BONUS)]);
}

// ---------- Results ----------
// Points count per game: they go back to 0 when a game starts, and when
// a game ends the top three are shown in the lobby until the next one.
function rankingOf(room) {
  const list = Object.values(room.players).slice().sort((a, b) => b.score - a.score);
  let place = 0;
  let prev = null;
  return list.map((p, i) => {
    if (p.score !== prev) {
      place = i + 1;
      prev = p.score;
    }
    return { name: p.name, score: p.score, place };
  });
}

function startGame(code, game) {
  Store.resetScores(code);
  // answers from an earlier game would otherwise count as "already answered"
  // when the same game is played again in this room
  Store.patchRoom(code, { lastResults: null, responses: {} });
  game.hostStart(code);
}

function resultsCard(room) {
  const res = room.lastResults;
  if (!res || !res.ranking || !res.ranking.length) return null;
  const game = Games[res.gameType];
  // only people who actually scored stand on the podium
  const top = res.ranking.filter((r) => r.place <= 3 && r.score > 0);
  const column = (place) => {
    const people = top.filter((r) => r.place === place);
    if (!people.length) return el("div", { class: "podium-col empty" }, []);
    return el("div", { class: "podium-col place-" + place }, [
      el("div", { class: "podium-names" }, people.map((r) => el("div", { class: "podium-name" }, [r.name]))),
      el("div", { class: "podium-score" }, [people[0].score + " " + t("common.pts")]),
      el("div", { class: "podium-block" }, [String(place)]),
    ]);
  };
  return el("div", { class: "card stack results-card" }, [
    el("h2", {}, [t("lobby.resultsTitle").replace("{game}", game ? game.meta().title : "")]),
    el("div", { class: "podium" }, [column(2), column(1), column(3)]),
    top.length ? el("button", { class: "btn secondary full", onclick: () => sharePodium(res) }, [t("lobby.sharePodium")]) : null,
  ]);
}

// The menu is split into categories (see GAME_CATEGORIES); within a
// category the games keep this order.
const GAME_CATEGORIES = [
  { id: "quick", games: ["finger", "wheel", "bomb"] },
  { id: "quiz", games: ["quiz", "weirdfact", "draw"] },
  { id: "social", games: ["nhie", "ttal", "madlibs"] },
  { id: "spicy", games: ["spicynhie", "blame"] },
  { id: "strategy", games: ["werewolf", "battleship"] },
  { id: "bar", games: ["kings", "maexle", "higherlower", "forehead", "quickdraw", "tugofwar", "perfectten", "steady", "memory"] },
];

function trailBoard(code) {
  const plank = (id) => {
    const g = Games[id];
    const meta = g.meta();
    return el("button", { class: "plank color-" + meta.markerColor, onclick: () => {
      if (g.renderRules) {
        configuringGameId = id;
        pendingSettings = { ...Store.getRoom(code).settings };
      } else {
        startGame(code, g);
      }
      render();
    } }, [
      el("div", { class: "marker" }, [markerSvg(meta.markerColor)]),
      el("div", { class: "text" }, [
        el("div", { class: "title" }, [meta.title]),
        el("div", { class: "subtitle" }, [meta.subtitle]),
      ]),
      el("div", { class: "difficulty" }, [meta.difficulty]),
      HELP[id]
        ? el("span", {
            class: "plank-help",
            role: "button",
            tabindex: "0",
            "aria-label": t("help.open") + ": " + meta.title,
            onclick: (e) => {
              e.stopPropagation();
              showHelp(id);
            },
            onkeydown: (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                showHelp(id);
              }
            },
          }, ["?"])
        : null,
    ]);
  };
  const listed = new Set();
  const sections = GAME_CATEGORIES.map((cat) => {
    const ids = cat.games.filter((id) => Games[id]);
    ids.forEach((id) => listed.add(id));
    if (!ids.length) return null;
    return el("section", { class: "trail-section" }, [
      el("h3", { class: "trail-heading" }, [t("lobby.categories." + cat.id)]),
      el("div", { class: "trail-board" }, ids.map(plank)),
    ]);
  });
  // any game not yet given a category still shows up, at the end
  const rest = Object.keys(Games).filter((id) => !listed.has(id));
  if (rest.length)
    sections.push(el("section", { class: "trail-section" }, [
      el("h3", { class: "trail-heading" }, [t("lobby.categories.other")]),
      el("div", { class: "trail-board" }, rest.map(plank)),
    ]));
  return el("div", { class: "trail-sections" }, sections);
}

// Pre-game "set the rules" screen for a game that has renderRules - the
// host adjusts a few draft settings (held only in pendingSettings, not
// yet synced) and only once "Start" is tapped do they get merged into
// room.settings and hostStart() actually fire.
function renderGameRulesScreen(room) {
  const code = room.code;
  const game = Games[configuringGameId];
  const meta = game.meta();
  root.innerHTML = "";
  const stage = el("div", { class: "stack" }, []);
  const shell = el("div", { class: "app-shell host-shell" }, [
    liftPass(code),
    el("div", { class: "card stack" }, [
      el("h2", {}, [meta.title]),
      el("p", { class: "center-note", style: "padding:0;" }, [t("lobby.gameRulesTitle")]),
    ]),
    stage,
    el("div", { style: "display:flex;gap:0.75rem;margin-top:1rem;" }, [
      el("button", {
        class: "btn secondary",
        style: "flex:none;",
        onclick: () => {
          configuringGameId = null;
          render();
        },
      }, [t("common.backToMenu")]),
      el("button", {
        class: "btn",
        style: "flex:1;",
        onclick: () => {
          Store.patchRoom(code, { settings: { ...Store.getRoom(code).settings, ...pendingSettings } });
          startGame(code, game);
          configuringGameId = null;
          render();
        },
      }, [t("lobby.startGame")]),
    ]),
  ]);
  root.appendChild(shell);
  root.appendChild(devSwitcher({ code }));
  game.renderRules(stage, pendingSettings, render);
}

function markerSvg(color) {
  const SHAPES = {
    blue: '<svg viewBox="0 0 24 24"><rect x="2" y="10" width="20" height="4" rx="1" fill="#ffffff" opacity="0.9"/></svg>',
    red: '<svg viewBox="0 0 24 24"><polygon points="12,2 22,12 12,22 2,12" fill="#ffffff" opacity="0.9"/></svg>',
    green: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#ffffff" opacity="0.9"/></svg>',
    purple:
      '<svg viewBox="0 0 24 24"><circle cx="9" cy="12" r="7" fill="#ffffff" opacity="0.55"/><circle cx="15" cy="12" r="7" fill="#ffffff" opacity="0.55"/></svg>',
    mustard: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="1" fill="#ffffff" opacity="0.9"/></svg>',
    orange: '<svg viewBox="0 0 24 24"><polygon points="12,3 21,20 3,20" fill="#ffffff" opacity="0.9"/></svg>',
    black:
      '<svg viewBox="0 0 24 24"><circle cx="11" cy="14" r="7" fill="#ffffff" opacity="0.9"/><rect x="10" y="3" width="2" height="6" fill="#ffffff" opacity="0.9"/><circle cx="11" cy="3" r="1.6" fill="#ffffff" opacity="0.9"/></svg>',
    teal:
      '<svg viewBox="0 0 24 24"><path d="M4 20 L7 19 L18 8 L16 6 L5 17 Z" fill="#ffffff" opacity="0.9"/><path d="M16 6 L18 4 L20 6 L18 8 Z" fill="#ffffff" opacity="0.9"/></svg>',
    moon: '<svg viewBox="0 0 24 24"><circle cx="11" cy="12" r="9" fill="#ffffff" opacity="0.9"/><circle cx="15.5" cy="9" r="8" fill="#241c3d"/></svg>',
    navy: '<svg viewBox="0 0 24 24"><path d="M12 3v15M8 7h8M5 13a7 7 0 0 0 14 0M5 13l-2 2M19 13l2 2" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.9"/><circle cx="12" cy="4" r="1.6" fill="#ffffff"/></svg>',
    pink: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.9"/><circle cx="12" cy="12" r="4" fill="#ffffff" opacity="0.9"/></svg>',
    crown: '<svg viewBox="0 0 24 24"><path d="M3 8 L7 13 L12 5 L17 13 L21 8 L19 19 H5 Z" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    updown: '<svg viewBox="0 0 24 24"><path d="M8 20 V5 M4 9 L8 5 L12 9 M16 4 V19 M12 15 L16 19 L20 15" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    bolt: '<svg viewBox="0 0 24 24"><path d="M13 2 L4 14 H11 L10 22 L20 9 H13 Z" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    stopwatch: '<svg viewBox="0 0 24 24"><circle cx="12" cy="14" r="8" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><path d="M12 14 V9 M10 2 H14 M12 2 V6" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    quad: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="8" height="8" rx="2" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><rect x="13" y="3" width="8" height="8" rx="2" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><rect x="3" y="13" width="8" height="8" rx="2" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><rect x="13" y="13" width="8" height="8" rx="2" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    dice: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="13" height="13" rx="3" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><rect x="9" y="9" width="12" height="12" rx="3" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><circle cx="7" cy="7" r="1.3" fill="#ffffff" opacity="0.92"/><circle cx="12" cy="12" r="1.3" fill="#ffffff" opacity="0.92"/><circle cx="15" cy="15" r="1.3" fill="#ffffff" opacity="0.92"/><circle cx="18" cy="18" r="1.3" fill="#ffffff" opacity="0.92"/></svg>',
    forehead: '<svg viewBox="0 0 24 24"><circle cx="12" cy="14" r="7" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><rect x="7" y="2" width="10" height="7" rx="1.5" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><path d="M9 15 Q12 18 15 15" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    rope: '<svg viewBox="0 0 24 24"><path d="M2 12 H22 M10 9 L12 12 L10 15 M14 9 L12 12 L14 15" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><circle cx="12" cy="12" r="2.2" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/></svg>',
    target: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><circle cx="12" cy="12" r="5" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/><circle cx="12" cy="12" r="1.6" fill="#ffffff" opacity="0.92"/></svg>',
    gold: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="9" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.9"/><path d="M12 13 L12 4 M12 13 L19.8 17.5 M12 13 L4.2 17.5" stroke="#ffffff" stroke-width="2" opacity="0.9"/><path d="M9.5 1.5 L14.5 1.5 L12 5 Z" fill="#ffffff"/></svg>',
    wine: '<svg viewBox="0 0 24 24"><rect x="10" y="4" width="4" height="10" rx="2" fill="#ffffff" opacity="0.9"/><circle cx="12" cy="18" r="2.2" fill="#ffffff" opacity="0.9"/></svg>',
  };
  const wrap = document.createElement("div");
  wrap.innerHTML = SHAPES[color] || SHAPES.green;
  return wrap.firstChild;
}

// A short, one-shot confetti burst for reveal moments. Appended once
// into a reveal screen's own container (which the caller must have
// given `position: relative` - .host-stage already has it baked in),
// it never needs cleanup: the next render tears the whole screen down
// anyway, same as every other element here.
function confettiBurst() {
  const COLORS = ["--piste-blue", "--piste-green", "--piste-red", "--lift-gold", "--piste-purple", "--piste-teal"];
  const wrap = el("div", { class: "confetti-burst" }, []);
  for (let i = 0; i < 18; i++) {
    const left = Math.random() * 100;
    const delay = Math.random() * 0.3;
    const duration = 0.8 + Math.random() * 0.7;
    const rotate = Math.round(Math.random() * 360);
    const color = COLORS[i % COLORS.length];
    wrap.appendChild(
      el("span", {
        class: "confetti-piece",
        style:
          "left:" + left + "%;background:var(" + color + ");" +
          "animation-delay:" + delay + "s;animation-duration:" + duration + "s;" +
          "transform:rotate(" + rotate + "deg);",
      }, [])
    );
  }
  return wrap;
}

function renderScoreboard(room) {
  const ranked = Object.values(room.players).sort((a, b) => b.score - a.score);
  return el(
    "div",
    { class: "scoreboard" },
    ranked.map((p, i) =>
      el("div", { class: "score-row" }, [
        el("div", { class: "rank" }, [String(i + 1)]),
        el("div", { class: "name" }, [p.name]),
        el("div", { class: "pts" }, [String(p.score)]),
      ])
    )
  );
}

function hostHelpers(code) {
  return {
    nextStep: (patch) => Store.patchRoom(code, patch),
    endGame: () => {
      const room = Store.getRoom(code);
      const ranking = room ? rankingOf(room) : [];
      const anyPoints = ranking.some((r) => r.score > 0);
      Store.patchRoom(code, {
        phase: "lobby",
        gameType: null,
        round: null,
        lastResults: anyPoints ? { gameType: room.gameType, ranking } : null,
      });
    },
    awardPoints: (awards) => {
      const room = Store.getRoom(code);
      Object.entries(awards).forEach(([playerId, delta]) => {
        const p = room.players[playerId];
        if (p) Store.setPlayerScore(code, playerId, p.score + delta);
      });
    },
  };
}

function playerHelpers(code, playerId) {
  return {
    submit: (roundKey, value) => Store.submitResponse(code, roundKey, playerId, value),
  };
}

function renderHostActive(room) {
  const code = room.code;
  const game = Games[room.gameType];
  root.innerHTML = "";
  const shell = el("div", { class: "app-shell host-shell" }, [
    liftPass(code),
  ]);
  const stage = el("div", {});
  shell.appendChild(stage);
  shell.appendChild(
    el("button", {
      class: "btn ghost",
      onclick: () => {
        if (game && game.cleanup) game.cleanup();
        hostHelpers(code).endGame();
        render();
      },
    }, [t("common.endGame")])
  );
  const chip = el("div", { class: "auto-chip-holder" }, []);
  shell.insertBefore(chip, shell.lastChild);
  root.appendChild(shell);
  root.appendChild(devSwitcher({ code }));
  if (game) game.renderHost(stage, room, { ...hostHelpers(code), rerender: render, scoreboard: () => renderScoreboard(room) });
  decorateAnswerReactions(stage, room, null);
  const waiting = waitingLine(room, game);
  if (waiting) shell.insertBefore(waiting, chip);
  armAutoAdvance(room, stage, chip);
}

// ---------- Host who plays along on the same device ----------
// Their phone shows the normal player view. The shared screen still has
// to run (it owns the timers, scoring and phase changes), so it is drawn
// into a hidden "engine" box; its buttons are mirrored into a host bar at
// the bottom. The engine only ever holds what a shared TV would show
// everyone, so opening it ("Show screen") gives the host no extra info.
let showEngine = false;

function renderHostPlayerActive(room, playerId) {
  const code = room.code;
  const game = Games[room.gameType];
  // one-screen games (Finger Roulette) are played on the host view itself
  if (!game || game.oneScreen) return renderHostActive(room);
  root.innerHTML = "";
  const playerStage = el("div", {});
  const engine = el("div", { class: "host-engine" + (showEngine ? " open" : "") }, []);
  const bar = el("div", { class: "host-bar" }, []);
  const shell = el("div", { class: "app-shell host-player" }, [liftPass(code, room.gameType), playerStage, engine]);
  root.appendChild(shell);
  root.appendChild(bar);

  game.renderHost(engine, room, { ...hostHelpers(code), rerender: render, scoreboard: () => renderScoreboard(room) });
  game.renderPlayer(playerStage, room, playerId, {
    submit: (roundKey, value) => playerHelpers(code, playerId).submit(roundKey, value),
  });
  const results = revealMirror(room, playerId);
  if (results) playerStage.appendChild(results);
  const reacts = results && results.querySelector(".rx-row") ? null : reactionBar(room, playerId);
  if (reacts) playerStage.appendChild(reacts);

  // host bar: the shared screen's buttons, then screen toggle + end game
  const actions = el("div", { class: "host-bar-actions" }, []);
  engine.querySelectorAll("button.btn").forEach((b) => {
    const label = b.textContent.trim();
    if (!label) return;
    const proxy = el("button", { class: b.className.replace(/\bfull\b/, "").trim() + " host-bar-btn" }, [label]);
    proxy.disabled = b.disabled;
    proxy.onclick = () => b.click();
    actions.appendChild(proxy);
  });
  const chip = el("div", { class: "auto-chip-holder" }, []);
  bar.appendChild(el("div", { class: "host-bar-row" }, [
    el("span", { class: "host-bar-label" }, [t("hostBar.label")]),
    chip,
  ]));
  const waiting = waitingLine(room, game);
  if (waiting) bar.appendChild(waiting);
  if (actions.childNodes.length) bar.appendChild(actions);
  bar.appendChild(el("div", { class: "host-bar-row" }, [
    el("button", {
      class: "btn ghost host-bar-small",
      onclick: () => {
        showEngine = !showEngine;
        render();
      },
    }, [showEngine ? t("hostBar.hideScreen") : t("hostBar.showScreen")]),
    el("button", {
      class: "btn ghost host-bar-small",
      onclick: () => {
        if (game.cleanup) game.cleanup();
        hostHelpers(code).endGame();
        render();
      },
    }, [t("common.endGame")]),
  ]));
  fitAboveBar(shell, bar);
  armAutoAdvance(room, engine, chip);
}

// The host bar grows with what it holds (who still has to answer, extra
// buttons), so the page gets exactly as much room at the bottom: the last
// answer on the page can always be scrolled up above the bar.
let barObserver = null;
function fitAboveBar(shell, bar) {
  if (barObserver) barObserver.disconnect();
  const fit = () => {
    if (!bar.isConnected) return;
    shell.style.paddingBottom = Math.ceil(bar.getBoundingClientRect().height + 24) + "px";
  };
  fit();
  requestAnimationFrame(fit);
  if (window.ResizeObserver) {
    barObserver = new ResizeObserver(fit);
    barObserver.observe(bar);
  }
}

// ---------- Auto-advance ----------
// Games mark the shared screen's main button with data-auto:
//   "collect" - go to voting / reveal; data-ready="1" once everyone is in
//   "next"    - next round (never set on the last round)
// With auto-advance on (lobby setting, default on) the button is pressed
// for the host: shortly after everyone has answered, and a few seconds
// after a result (with a visible countdown and a Pause button).
const AUTO_COLLECT_MS = 1500;
const AUTO_NEXT_MS = 10000;
let auto = { sig: null, timer: null, due: 0, kind: null, paused: null, ticker: null };

function cancelAuto() {
  clearTimeout(auto.timer);
  clearInterval(auto.ticker);
  auto = { sig: null, timer: null, due: 0, kind: null, paused: auto.paused, ticker: null };
}

function armAutoAdvance(room, scope, chipHolder) {
  if (room.settings.autoAdvance === false) return cancelAuto();
  let kind = null;
  if (scope.querySelector('[data-auto="collect"][data-ready="1"]')) kind = "collect";
  else if (scope.querySelector('[data-auto="next"]')) kind = "next";
  if (!kind) return cancelAuto();
  const sig = JSON.stringify([room.gameType, room.round, kind]);
  if (auto.sig !== sig) {
    cancelAuto();
    auto.sig = sig;
    auto.kind = kind;
    auto.due = Date.now() + (kind === "next" ? AUTO_NEXT_MS : AUTO_COLLECT_MS);
    if (auto.paused !== sig) scheduleAuto();
  }
  if (kind === "next") drawAutoChip(chipHolder);
}

function scheduleAuto() {
  clearTimeout(auto.timer);
  const kind = auto.kind;
  auto.timer = setTimeout(() => {
    const btn = document.querySelector('[data-auto="' + kind + '"]' + (kind === "collect" ? '[data-ready="1"]' : ""));
    if (btn && !btn.disabled) btn.click();
  }, Math.max(0, auto.due - Date.now()));
}

function drawAutoChip(holder) {
  if (!holder) return;
  const text = el("span", {}, []);
  const pausedNow = () => auto.paused === auto.sig;
  const toggle = el("button", {
    class: "auto-chip-btn",
    onclick: () => {
      if (pausedNow()) {
        auto.paused = null;
        auto.due = Date.now() + AUTO_NEXT_MS;
        scheduleAuto();
      } else {
        auto.paused = auto.sig;
        clearTimeout(auto.timer);
      }
      paint();
    },
  }, []);
  const paint = () => {
    if (pausedNow()) {
      text.textContent = t("hostBar.paused");
      toggle.textContent = t("hostBar.resume");
    } else {
      const s = Math.max(0, Math.ceil((auto.due - Date.now()) / 1000));
      text.textContent = t("hostBar.nextIn").replace("{s}", s);
      toggle.textContent = t("hostBar.pause");
    }
  };
  holder.innerHTML = "";
  holder.appendChild(el("div", { class: "auto-chip" }, [text, toggle]));
  paint();
  clearInterval(auto.ticker);
  auto.ticker = setInterval(paint, 250);
}

// ---------- Player view ----------

function renderPlayerLobby(room, playerId) {
  const code = room.code;
  root.innerHTML = "";
  root.appendChild(
    el("div", { class: "app-shell" }, [
      liftPass(code),
      resultsCard(room),
      el("div", { class: "card" }, [
        el("p", { class: "center-note" }, [t("lobby.waitingForHost")]),
      ]),
      el("div", { class: "card stack" }, [
        el("h2", {}, [t("lobby.players")]),
        el(
          "div",
          { class: "player-list" },
          Object.values(room.players).map((p) =>
            el("span", { class: "chip" }, [p.id === playerId ? p.name + " " + t("lobby.you") : p.name])
          )
        ),
      ]),
      el("button", {
        class: "btn ghost leave-btn",
        onclick: () => {
          Store.removePlayer(code, playerId);
          clearIdentity();
          render();
        },
      }, [t("lobby.leaveRoom")]),
    ])
  );
  root.appendChild(devSwitcher({ code }));
}

function renderPlayerActive(room, playerId) {
  const code = room.code;
  const game = Games[room.gameType];
  root.innerHTML = "";
  const shell = el("div", { class: "app-shell" }, [liftPass(code, room.gameType)]);
  const stage = el("div", {});
  shell.appendChild(stage);
  root.appendChild(shell);
  root.appendChild(devSwitcher({ code }));
  if (game)
    game.renderPlayer(stage, room, playerId, {
      submit: (roundKey, value) => playerHelpers(code, playerId).submit(roundKey, value),
    });
  const results = revealMirror(room, playerId);
  if (results) shell.appendChild(results);
  const bar = results && results.querySelector(".rx-row") ? null : reactionBar(room, playerId);
  if (bar) shell.appendChild(bar);
}

// ---------- Emoji reactions ----------
// During any reveal, every phone gets a row of emoji; a tap floats that
// emoji up over every screen in the room (shared screen included).
// Each player's latest reaction is kept as { e: emoji, n: counter } under
// responses.reactions, so a new tap is recognised by its new counter.
const REACTIONS = ["😂", "🔥", "💀", "😳", "👏"];
let reactionSeen = null; // "code" -> { playerId: n }
let lastReactAt = 0;

function reactionBar(room, playerId) {
  if (!room.round || room.round.phase !== "reveal") return null;
  return el("div", { class: "react-bar" }, REACTIONS.map((emoji) =>
    el("button", {
      class: "react-btn",
      "aria-label": emoji,
      onclick: () => {
        const now = Date.now();
        if (now - lastReactAt < 350) return;
        lastReactAt = now;
        const mine = ((Store.getRoom(room.code).responses.reactions || {})[playerId] || {}).value;
        Store.submitResponse(room.code, "reactions", playerId, { e: emoji, n: ((mine && mine.n) || 0) + 1 });
      },
    }, [emoji])
  ));
}

function floatReactions(room) {
  const all = (room.responses && room.responses.reactions) || {};
  const first = !reactionSeen || reactionSeen.code !== room.code;
  if (first) reactionSeen = { code: room.code, n: {} };
  Object.entries(all).forEach(([pid, entry]) => {
    const v = entry && entry.value;
    if (!v) return;
    const seen = reactionSeen.n[pid] || 0;
    reactionSeen.n[pid] = v.n;
    if (first || v.n <= seen || !REACTIONS.includes(v.e)) return;
    let layer = document.querySelector(".react-layer");
    if (!layer) {
      layer = el("div", { class: "react-layer", "aria-hidden": "true" }, []);
      document.body.appendChild(layer);
    }
    const f = el("span", { class: "react-float" }, [v.e]);
    f.style.left = 8 + Math.random() * 80 + "%";
    layer.appendChild(f);
    setTimeout(() => f.remove(), 2600);
  });
}

// Reactions per answer: answer cards in a reveal that carry
// data-react-key (the round's answers key) and data-pid get a tally of the
// emoji they received, and - on players' phones - a row of emoji to tap.
// Each player keeps one entry per round: responses["rx:<key>"][me] =
// { value: { [answerPid]: { [emoji]: count } } }; a tap also floats the
// emoji over every screen (the reactions above).
function decorateAnswerReactions(scope, room, playerId) {
  const cards = scope.querySelectorAll("[data-react-key][data-pid]");
  if (!cards.length) return false;
  cards.forEach((card) => {
    const key = "rx:" + card.dataset.reactKey;
    const target = card.dataset.pid;
    const totals = {};
    Object.values((room.responses && room.responses[key]) || {}).forEach((entry) => {
      const mine = (entry && entry.value && entry.value[target]) || {};
      Object.entries(mine).forEach(([e, n]) => (totals[e] = (totals[e] || 0) + n));
    });
    const shown = REACTIONS.filter((e) => totals[e]);
    if (shown.length) {
      card.appendChild(el("div", { class: "rx-tally" }, shown.map((e) => el("span", {}, [e + " " + totals[e]]))));
    }
    if (!playerId) return;
    card.appendChild(
      el("div", { class: "rx-row" }, REACTIONS.map((emoji) =>
        el("button", {
          class: "rx-btn",
          "aria-label": emoji,
          onclick: () => {
            const now = Date.now();
            if (now - lastReactAt < 300) return;
            lastReactAt = now;
            const fresh = Store.getRoom(room.code);
            const mineAll = { ...((((fresh.responses[key] || {})[playerId]) || {}).value || {}) };
            const forTarget = { ...(mineAll[target] || {}) };
            forTarget[emoji] = (forTarget[emoji] || 0) + 1;
            mineAll[target] = forTarget;
            Store.submitResponse(room.code, key, playerId, mineAll);
            const last = ((fresh.responses.reactions || {})[playerId] || {}).value;
            Store.submitResponse(room.code, "reactions", playerId, { e: emoji, n: ((last && last.n) || 0) + 1 });
          },
        }, [emoji])
      ))
    );
  });
  return true;
}

// short buzz on a player's phone whenever the game moves to a new step
let lastStepKey = null;
function buzzOnNewStep(room, identity) {
  const r = room.round || {};
  const key = JSON.stringify([room.code, room.phase, room.gameType, r.phase, r.qIndex, r.promptIndex, r.stmtIndex, r.playerIndex, r.r, r.m]);
  if (lastStepKey !== null && key !== lastStepKey && identity.playerId && room.phase !== "lobby") {
    try {
      if (navigator.vibrate) navigator.vibrate(45);
    } catch (e) {}
  }
  lastStepKey = key;
}

// ---------- Podium as an image to share ----------
function podiumImage(res) {
  const game = Games[res.gameType];
  const top = res.ranking.filter((r) => r.place <= 3 && r.score > 0);
  const c = document.createElement("canvas");
  c.width = 900;
  c.height = 1000;
  const g = c.getContext("2d");
  const css = getComputedStyle(document.documentElement);
  const v = (n, d) => (css.getPropertyValue(n) || "").trim() || d;
  g.fillStyle = v("--night", "#10151c");
  g.fillRect(0, 0, 900, 1000);
  g.textAlign = "center";
  g.fillStyle = v("--lift-gold", "#e8a33d");
  g.font = "800 44px 'Big Shoulders Display', sans-serif";
  g.fillText("PISTE NIGHT", 450, 95);
  g.fillStyle = v("--snow", "#f3f6f8");
  g.font = "700 46px sans-serif";
  g.fillText(game ? game.meta().title : "", 450, 170);
  const cols = { 1: { x: 450, h: 360, c: v("--lift-gold", "#e8a33d") }, 2: { x: 170, h: 260, c: "#c9d3dc" }, 3: { x: 730, h: 190, c: "#c58a5a" } };
  [1, 2, 3].forEach((place) => {
    const people = top.filter((r) => r.place === place);
    if (!people.length) return;
    const col = cols[place];
    const base = 920;
    g.fillStyle = col.c;
    g.fillRect(col.x - 125, base - col.h, 250, col.h);
    g.fillStyle = v("--night", "#10151c");
    g.font = "800 90px 'Big Shoulders Display', sans-serif";
    g.fillText(String(place), col.x, base - col.h + 100);
    g.fillStyle = v("--snow", "#f3f6f8");
    g.font = "700 36px sans-serif";
    people.slice(0, 3).forEach((p, k) => {
      const name = p.name.length > 14 ? p.name.slice(0, 13) + "…" : p.name;
      g.fillText(name, col.x, base - col.h - 70 - (people.length - 1 - k) * 42);
    });
    g.font = "26px sans-serif";
    g.fillStyle = v("--snow-dim", "#aab4c0");
    g.fillText(people[0].score + " " + t("common.pts"), col.x, base - col.h - 25);
  });
  return c;
}

function sharePodium(res) {
  const canvas = podiumImage(res);
  const showImage = () => {
    const img = el("img", { src: canvas.toDataURL("image/png"), alt: t("lobby.podiumAlt") }, []);
    const box = el("div", { class: "share-overlay", onclick: (e) => e.target === box && box.remove() }, [
      el("div", { class: "card stack" }, [
        img,
        el("p", { class: "center-note", style: "padding:0;" }, [t("lobby.holdToSave")]),
        el("button", { class: "btn full", onclick: () => box.remove() }, [t("common.close")]),
      ]),
    ]);
    document.body.appendChild(box);
  };
  canvas.toBlob((blob) => {
    const file = blob && new File([blob], "piste-night-podium.png", { type: "image/png" });
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: "Piste Night" }).catch((e) => {
        if (!e || e.name !== "AbortError") showImage();
      });
    } else {
      showImage();
    }
  }, "image/png");
}

// ---------- Results on every phone ----------
// During a reveal, players get the same results the shared screen shows
// (answers, votes, who wrote what, scoreboard), so nobody has to crowd
// around one screen - and a host who plays along sees them too. Drawn by
// the game's own renderHost with do-nothing helpers, then stripped of
// buttons, timers and the repeated question.
function revealMirror(room, playerId) {
  const game = Games[room.gameType];
  if (!game || !game.revealOnPhones || !room.round || room.round.phase !== "reveal") return null;
  const box = el("div", { class: "reveal-mirror" }, []);
  const noop = () => {};
  try {
    game.renderHost(box, room, {
      nextStep: noop,
      endGame: noop,
      awardPoints: noop,
      rerender: noop,
      scoreboard: () => renderScoreboard(room),
    });
  } catch (e) {
    return null;
  }
  box.querySelectorAll("button, .timer-bar, [data-auto]").forEach((n) => n.remove());
  box.querySelectorAll(".host-stage > .prompt, .host-stage > .center-note, .host-stage > .tier-note").forEach((n) => n.remove());
  if (!box.textContent.trim()) return null;
  decorateAnswerReactions(box, room, playerId);
  return el("div", { class: "reveal-mirror-wrap" }, [el("h2", {}, [t("common.results")]), box]);
}

// ---------- Root render / subscription ----------

let unsubscribe = null;

// ---------- Keeping typed text ----------
// Every room change redraws the whole screen. So that nobody loses a
// half-typed answer when someone else joins or submits:
//  - while you're typing (a text field has focus) and the round itself
//    hasn't moved on, the redraw waits until you leave the field;
//  - when it does redraw, whatever was typed is put back into the same
//    field, as long as you're still on the same step of the game.
let lastScreenSig = null;
let pendingRoom = null;
let pendingDraw = null;

function screenSig(room, identity) {
  if (!room) return "none";
  return JSON.stringify([identity.code, identity.role, identity.playerId || null, room.phase, room.gameType, room.round]);
}

function typingField() {
  const a = document.activeElement;
  if (!a || !root.contains(a)) return null;
  if (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && (!a.type || a.type === "text") && !a.readOnly)) return a;
  return null;
}

function fieldKey(input, i) {
  return input.dataset.keep || (input.placeholder || "") + "#" + i;
}

function snapshotFields() {
  const out = {};
  root.querySelectorAll('input[type="text"]:not([readonly]), input:not([type]), textarea').forEach((inp, i) => {
    if (inp.value) out[fieldKey(inp, i)] = { value: inp.value, focused: inp === document.activeElement, start: inp.selectionStart, end: inp.selectionEnd };
  });
  return out;
}

function restoreFields(saved) {
  root.querySelectorAll('input[type="text"]:not([readonly]), input:not([type]), textarea').forEach((inp, i) => {
    const s = saved[fieldKey(inp, i)];
    if (!s || inp.value) return;
    inp.value = s.value;
    if (s.focused) {
      inp.focus();
      try {
        inp.setSelectionRange(s.start, s.end);
      } catch (e) {}
    }
  });
}

document.addEventListener("focusout", () => {
  if (!pendingRoom) return;
  // a short delay, so a tap on "Submit" still lands on the button that
  // was there when you tapped it
  clearTimeout(pendingDraw);
  pendingDraw = setTimeout(() => {
    if (!pendingRoom || typingField()) return;
    const room = pendingRoom;
    pendingRoom = null;
    if (currentDraw) currentDraw(room, true);
  }, 300);
});

let currentDraw = null;

// ---------- Keep the host's screen awake during a game ----------
let wakeLock = null;
let wakeBlocked = false;
function wantWakeLock(on) {
  if (wakeBlocked || !("wakeLock" in navigator)) return;
  // some pages (like an embedded preview) aren't allowed to keep the
  // screen on: check first, and never ask again once refused
  const policy = document.featurePolicy || document.permissionsPolicy;
  if (policy && policy.allowsFeature && !policy.allowsFeature("screen-wake-lock")) {
    wakeBlocked = true;
    return;
  }
  if (on && !wakeLock && document.visibilityState === "visible") {
    navigator.wakeLock
      .request("screen")
      .then((lock) => {
        wakeLock = lock;
        lock.addEventListener("release", () => (wakeLock = null));
      })
      .catch(() => (wakeBlocked = true)); // not allowed here: carry on without it
  } else if (!on && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}
let wakeWanted = false;
document.addEventListener("visibilitychange", () => wantWakeLock(wakeWanted));

window.addEventListener("pisteNight:storage-full", () => {
  if (document.querySelector(".storage-toast")) return;
  const toast = el("div", { class: "storage-toast" }, [t("common.storageFull")]);
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 6000);
});

// guard against redraw loops: log (with where it came from) when the
// screen is redrawn more than 40 times in a second
let renderBurst = { n: 0, at: 0 };
function noteRender(kind) {
  const now = performance.now();
  if (now - renderBurst.at > 1000) renderBurst = { n: 0, at: now };
  renderBurst.n++;
  if (/[?&]debug=1/.test(location.search)) console.log("[render]", kind, renderBurst.n);
  if (renderBurst.n === 40) console.warn("[Piste Night] redraw loop?", kind, new Error().stack);
  return renderBurst.n < 200;
}

const STALE_ROOM_MS = 60 * 60 * 1000;
let staleChecked = false;

function render() {
  if (!noteRender("render")) return;
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }

  const params = new URLSearchParams(location.search);
  const autojoinCode = params.get("autojoin");
  let identity = getIdentity();
  // only a room remembered from before this page opened is checked for age
  if (staleChecked === false) staleChecked = identity ? "pending" : true;

  pendingRoom = null;
  if (!identity && autojoinCode) {
    renderAutojoin(autojoinCode);
    return;
  }

  if (!identity) {
    renderLanding();
    return;
  }

  const draw = (room, force) => {
    if (!noteRender("draw")) return;
    // Opening the app brings you back to the room you were in, but not to
    // one where nothing has happened for an hour (e.g. yesterday's game)
    if (room && staleChecked === "pending" && Store.isRemote) {
      staleChecked = true;
      const last = Store.lastActivity(identity.code);
      if (last && Date.now() - last > STALE_ROOM_MS) {
        clearIdentity();
        renderLanding();
        return;
      }
    }
    if (room) {
      floatReactions(room);
      buzzOnNewStep(room, identity);
    }
    if (window.__pisteNightSuspendRender) return;
    if (!room) {
      clearIdentity();
      renderLanding();
      return;
    }
    if (Store.isRemote) {
      const changed = followHostRole(room, identity);
      if (changed === "gone") return;
      if (changed) identity = changed;
    }
    const sig = screenSig(room, identity);
    if (!force && typingField() && sig === lastScreenSig) {
      pendingRoom = room; // drawn once you leave the text field
      return;
    }
    pendingRoom = null;
    const saved = sig === lastScreenSig ? snapshotFields() : {};
    lastScreenSig = sig;
    clearTimerBars();
    wakeWanted = identity.role === "host" && room.phase !== "lobby";
    wantWakeLock(wakeWanted);
    if (identity.role === "host") {
      // a host who also plays on this device (see playAlongCard)
      if (identity.playerId && !room.players[identity.playerId]) {
        identity = { role: "host", code: identity.code };
        setIdentity(identity);
      }
      if (room.phase === "lobby") renderHostLobby(room);
      else if (identity.playerId) renderHostPlayerActive(room, identity.playerId);
      else renderHostActive(room);
    } else {
      if (!room.players[identity.playerId]) {
        clearIdentity();
        renderLanding();
        return;
      }
      if (room.phase === "lobby") renderPlayerLobby(room, identity.playerId);
      else renderPlayerActive(room, identity.playerId);
    }
    restoreFields(saved);
  };
  currentDraw = draw;
  if (Store.isRemote && !Store.getRoom(identity.code)) renderLoading();
  unsubscribe = Store.subscribe(identity.code, (room) => draw(room, false));
}

function renderLoading() {
  root.innerHTML = "";
  root.appendChild(el("div", { class: "app-shell loading-screen" }, [el("div", { class: "loading-dot" }, []), el("p", { class: "center-note" }, [t("common.connecting")])]));
}

// Online, who runs the game is decided by the database (room.hostUid
// follows Store.hostUid). When the host's phone goes quiet, a player's
// phone takes over (see store-supabase.js); this keeps this tab's role in
// line: a phone that became host turns into "host who plays along", a
// phone that lost the host role carries on as the player it is - or, if
// it wasn't playing, goes back to the start screen with a note.
function followHostRole(room, identity) {
  const amHost = Store.isHost(room.code);
  const myPlayer = identity.playerId && room.players[identity.playerId] && room.players[identity.playerId].owner === Store.uid
    ? identity.playerId
    : Object.values(room.players).find((p) => p.owner === Store.uid)?.id || null;
  if (identity.role === "host" && !amHost && Store.hostUid(room.code)) {
    if (myPlayer) {
      const next = { role: "player", code: room.code, playerId: myPlayer };
      setIdentity(next);
      toast(t("host.lostHost"));
      return next;
    }
    clearIdentity();
    toast(t("host.lostHost"));
    renderLanding();
    return "gone";
  }
  if (identity.role !== "host" && amHost) {
    const next = { role: "host", code: room.code, playerId: myPlayer || identity.playerId };
    setIdentity(next);
    toast(t("host.becameHost"));
    return next;
  }
  // this phone's player spot (host who plays along, or a player) follows
  // the database: the spot it owns there
  if (myPlayer && myPlayer !== identity.playerId) {
    const next = { ...identity, playerId: myPlayer };
    setIdentity(next);
    return next;
  }
  return null;
}

function toast(text) {
  const old = document.querySelector(".app-toast");
  if (old) old.remove();
  const n = el("div", { class: "app-toast", role: "status" }, [text]);
  document.body.appendChild(n);
  setTimeout(() => n.remove(), 4500);
}

window.addEventListener("pisteNight:sync-error", () => toast(t("common.syncError")));

function renderAutojoin(code) {
  root.innerHTML = "";
  root.appendChild(
    el("div", { class: "app-shell" }, [
      liftPass(code),
      (() => {
        const form = joinForm({
          getCode: () => code,
          role: "player",
          buttonLabel: t("landing.joinSubmit"),
          onJoined: () => history.replaceState(null, "", location.pathname),
        });
        return el("div", { class: "card stack" }, [
          el("span", { class: "field-label" }, [t("landing.joinNameLabel")]),
          form.nameInput,
          form.error,
          form.ask,
          form.button,
        ]);
      })(),
    ])
  );
}

(async function init() {
  root.innerHTML = "";
  root.appendChild(el("div", { class: "app-shell loading-screen" }, [el("div", { class: "loading-dot" }, []), el("p", { class: "center-note" }, ["Loading…"])]));
  try {
    await I18N.load();
    await Promise.all(DataLoads);
  } catch (e) {
    loadFailed();
    return;
  }
  await pickStore();
  render();
})();

// Online (shared rooms in Supabase) when configured and reachable;
// otherwise this device only, as before (e.g. inside the Claude preview,
// which may not connect to other sites).
async function pickStore() {
  // "?dev=1" in the address turns on test mode for this tab (same as
  // tapping the logo 5 times): its own sign-in, so several tabs on one
  // computer can each be a different player
  try {
    if (new URLSearchParams(location.search).get("dev") === "1") sessionStorage.setItem("pisteNight.dev", "1");
  } catch (e) {}
  const cfg = window.PISTE_SUPABASE;
  if (!cfg || !cfg.url || !cfg.key || typeof SupabaseStore === "undefined" || !window.supabase) return;
  try {
    const dev = sessionStorage.getItem("pisteNight.dev") === "1";
    await SupabaseStore.init(cfg, { useSessionStorage: dev });
    Store = SupabaseStore;
  } catch (e) {
    console.warn("[Piste Night] playing offline:", e && (e.message || e));
    window.__pisteNightOffline = true;
  }
}

function loadFailed() {
  {
    root.innerHTML = "";
    root.appendChild(
      el("div", { class: "app-shell" }, [
        el("div", { class: "card stack" }, [
          el("p", { class: "center-note" }, [I18N.strings ? t("common.loadFailed") : "Something didn't load. Check your connection and try again."]),
          el("button", { class: "btn full", onclick: () => location.reload() }, [I18N.strings ? t("common.tryAgain") : "Try again"]),
        ]),
      ])
    );
  }
}
