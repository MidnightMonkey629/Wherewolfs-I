/*
 * Store: the data-layer abstraction for Piste Night.
 *
 * This file is the ONLY place that knows how room data is actually
 * persisted and synced. Right now it is backed by localStorage + a
 * short poll, so a solo tester can open two browser tabs on one
 * device and see both "host" and "player" update live without any
 * server. When the Supabase project exists, this file gets replaced
 * with one that talks to Supabase tables/realtime channels, but every
 * function signature below (createRoom, joinRoom, getRoom, subscribe,
 * patchRoom, submitResponse) stays the same, so no other file needs
 * to change.
 */

const LocalStore = (() => {
  const DB_KEY = "pisteNight.rooms.v1";
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no O/I to avoid confusion with 0/1

  function loadAll() {
    try {
      return JSON.parse(localStorage.getItem(DB_KEY)) || {};
    } catch (e) {
      return {};
    }
  }

  const ROOM_MAX_AGE_MS = 24 * 60 * 60 * 1000;

  // Rooms are only meant to last one evening: a room nobody has touched
  // for a day is dropped whenever the store is written.
  function dropOld(rooms) {
    const cutoff = Date.now() - ROOM_MAX_AGE_MS;
    Object.keys(rooms).forEach((code) => {
      const r = rooms[code];
      if (!r || (r.updatedAt || r.createdAt || 0) < cutoff) delete rooms[code];
    });
  }

  function saveAll(rooms, keepCode) {
    if (keepCode && rooms[keepCode]) rooms[keepCode].updatedAt = Date.now();
    dropOld(rooms);
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(rooms));
    } catch (e) {
      // storage full: keep only the room in use and try once more
      Object.keys(rooms).forEach((c) => c !== keepCode && delete rooms[c]);
      try {
        localStorage.setItem(DB_KEY, JSON.stringify(rooms));
      } catch (e2) {
        window.dispatchEvent(new CustomEvent("pisteNight:storage-full"));
        return false;
      }
    }
    // Let other tabs on the same device notice immediately too.
    window.dispatchEvent(new CustomEvent("pisteNight:local-write"));
    return true;
  }

  function genCode() {
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    return code;
  }

  function genId(prefix) {
    return prefix + "_" + Math.random().toString(36).slice(2, 9);
  }

  function emptyRoom(code) {
    return {
      code,
      phase: "lobby", // lobby | playing | ended
      gameType: null, // "quiz" | "weirdfact" | "nhie"
      settings: { drinkMode: true, timerSeconds: 20, bombTickStyle: "constant", drawSeconds: 80 },
      round: null, // current round's own state, shape depends on gameType
      players: {}, // playerId -> { id, name, score, joinedAt }
      responses: {}, // roundKey -> { playerId -> { value, submittedAt } }
      createdAt: Date.now(),
    };
  }

  return {
    createRoom() {
      const rooms = loadAll();
      let code;
      do {
        code = genCode();
      } while (rooms[code]);
      rooms[code] = emptyRoom(code);
      saveAll(rooms, code);
      return code;
    },

    roomExists(code) {
      const rooms = loadAll();
      return !!rooms[code];
    },

    isRemote: false,
    isHost() {
      return true;
    },

    // { exists, players: [{ id, name }] } - same shape as the online store
    lookup(code) {
      const room = loadAll()[(code || "").toUpperCase()];
      return {
        exists: !!room,
        players: room ? Object.values(room.players).map((p) => ({ id: p.id, name: p.name })) : [],
      };
    },

    claimPlayer(code, playerId) {
      const room = loadAll()[code];
      return !!(room && room.players[playerId]);
    },

    loadRoom(code) {
      return loadAll()[code] || null;
    },

    joinRoom(code, name) {
      const rooms = loadAll();
      if (!rooms[code]) return null;
      const playerId = genId("p");
      rooms[code].players[playerId] = {
        id: playerId,
        name: (name || "Player").trim().slice(0, 24),
        score: 0,
        joinedAt: Date.now(),
      };
      saveAll(rooms, code);
      return playerId;
    },

    getRoom(code) {
      const rooms = loadAll();
      return rooms[code] || null;
    },

    // Generic merge-patch of top-level room fields (phase, gameType, round, settings).
    patchRoom(code, patch) {
      const rooms = loadAll();
      if (!rooms[code]) return;
      Object.assign(rooms[code], patch);
      saveAll(rooms, code);
    },

    // Removes a player and everything they handed in, so "everyone has
    // answered" only ever counts the people still in the room.
    removePlayer(code, playerId) {
      const rooms = loadAll();
      if (!rooms[code] || !rooms[code].players[playerId]) return;
      delete rooms[code].players[playerId];
      Object.values(rooms[code].responses || {}).forEach((byPlayer) => {
        if (byPlayer) delete byPlayer[playerId];
      });
      saveAll(rooms, code);
    },

    // Same name, ignoring case and spaces at the ends (null if none).
    findPlayerByName(code, name) {
      const room = loadAll()[code];
      if (!room) return null;
      const want = (name || "").trim().toLowerCase();
      return Object.values(room.players).find((p) => p.name.trim().toLowerCase() === want) || null;
    },

    // Every new game starts from zero points.
    resetScores(code) {
      const rooms = loadAll();
      if (!rooms[code]) return;
      Object.values(rooms[code].players).forEach((p) => (p.score = 0));
      saveAll(rooms, code);
    },

    setPlayerScore(code, playerId, score) {
      const rooms = loadAll();
      if (!rooms[code] || !rooms[code].players[playerId]) return;
      rooms[code].players[playerId].score = score;
      saveAll(rooms, code);
    },

    submitResponse(code, roundKey, playerId, value) {
      const rooms = loadAll();
      if (!rooms[code]) return;
      rooms[code].responses[roundKey] = rooms[code].responses[roundKey] || {};
      rooms[code].responses[roundKey][playerId] = {
        value,
        submittedAt: Date.now(),
      };
      saveAll(rooms, code);
    },

    clearResponses(code, roundKey) {
      const rooms = loadAll();
      if (!rooms[code]) return;
      rooms[code].responses[roundKey] = {};
      saveAll(rooms, code);
    },

    // Calls cb(room) immediately and again whenever the room changes.
    // Returns an unsubscribe function.
    subscribe(code, cb) {
      let lastJson = null;
      const tick = () => {
        const room = loadAll()[code] || null;
        const json = JSON.stringify(room);
        if (json !== lastJson) {
          lastJson = json;
          cb(room);
        }
      };
      tick();
      const interval = setInterval(tick, 600);
      const onLocalWrite = () => tick();
      window.addEventListener("pisteNight:local-write", onLocalWrite);
      window.addEventListener("storage", onLocalWrite);
      return () => {
        clearInterval(interval);
        window.removeEventListener("pisteNight:local-write", onLocalWrite);
        window.removeEventListener("storage", onLocalWrite);
      };
    },
  };
})();

// The store the app uses. Starts as the local one (this device only);
// app.js swaps in SupabaseStore at start-up when the online database can
// be reached, so every phone shares the same rooms.
var Store = LocalStore;
