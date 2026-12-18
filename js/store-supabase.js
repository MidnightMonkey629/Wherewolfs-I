/*
 * SupabaseStore: the online version of Store (see store.js for the API).
 *
 * The rest of the app reads rooms synchronously (Store.getRoom) and fires
 * writes without waiting (Store.patchRoom, submitResponse, ...). To keep
 * that, this store holds a local copy of each room it follows:
 *  - a write changes the local copy at once (so the screen updates now)
 *    and is queued; the queue sends writes to Supabase one at a time,
 *    in order, through the pn_* database functions;
 *  - Supabase Realtime says "something changed in this room"; the store
 *    then fetches the whole room again (pn_get_room) - unless own writes
 *    are still on their way, in which case it fetches right after them;
 *  - a slow poll is the safety net if a Realtime message gets lost.
 *
 * Also here:
 *  - anonymous sign-in: every phone gets its own id (uid) without an
 *    account, kept in the browser so a closed tab can come back;
 *  - one clock for everyone: Date.now() is shifted to the server's time,
 *    so timers end at the same moment on every phone;
 *  - host watch: the host's phone sends a heartbeat; players' phones ask
 *    the server to make them host when the heartbeat stops (pn_claim_host).
 */

const SupabaseStore = (() => {
  const SYNC_POLL_MS = 6000;
  const HEARTBEAT_MS = 5000;
  const HOST_CHECK_MS = 8000;
  const HOST_STALE_S = 20;
  const META_KEYS = ["serverNow", "hostSeenAt", "version", "updatedAt"];

  let client = null;
  let uid = null;
  const rooms = {}; // code -> room (local copy)
  const meta = {}; // code -> { hostUid, hostSeenAt, version }
  const listeners = {}; // code -> Set(cb)
  const followers = {}; // code -> { channel, poll, refetchTimer, hostTimer }
  const queue = [];
  let sending = false;
  let pendingScores = null;
  let lastError = 0;

  // ---------- the server clock ----------
  const realNow = Date.now.bind(Date);
  let clockOffset = 0;
  async function syncClock() {
    const t0 = realNow();
    const { data, error } = await client.rpc("pn_now");
    const t1 = realNow();
    if (error || typeof data !== "number") throw error || new Error("no server time");
    clockOffset = Math.round(data - (t0 + t1) / 2);
    Date.now = () => realNow() + clockOffset;
  }

  // ---------- start-up ----------
  async function init(cfg, { useSessionStorage } = {}) {
    if (!window.supabase || !window.supabase.createClient) throw new Error("supabase library not loaded");
    client = window.supabase.createClient(cfg.url, cfg.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: "pisteNight.auth",
        storage: useSessionStorage ? window.sessionStorage : window.localStorage,
      },
      realtime: { params: { eventsPerSecond: 20 } },
    });
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000));
    await Promise.race([
      (async () => {
        let { data } = await client.auth.getSession();
        if (!data.session) {
          const res = await client.auth.signInAnonymously();
          if (res.error) throw res.error;
          data = { session: res.data.session };
        }
        uid = data.session.user.id;
        await syncClock();
      })(),
      timeout,
    ]);
    setInterval(() => syncClock().catch(() => {}), 60000);
    return true;
  }

  // "?debug=1" in the address: log what the store does
  const DEBUG = /[?&]debug=1/.test(location.search);
  const dlog = (...a) => DEBUG && console.log("[store]", ...a);

  // ---------- helpers ----------
  function notify(code) {
    dlog("notify", code, rooms[code] && rooms[code].phase, rooms[code] && rooms[code].round && rooms[code].round.phase);
    const set = listeners[code];
    if (!set) return;
    const room = rooms[code] || null;
    set.forEach((cb) => {
      try {
        cb(room);
      } catch (e) {
        console.error(e);
      }
    });
  }

  function reportError(err) {
    console.warn("[Piste Night] sync problem:", err && (err.message || err));
    const now = realNow();
    if (now - lastError > 8000) {
      lastError = now;
      window.dispatchEvent(new CustomEvent("pisteNight:sync-error", { detail: err }));
    }
  }

  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw error;
    return data;
  }

  function enqueue(code, name, args) {
    queue.push({ code, name, args });
    pump();
  }

  async function pump() {
    dlog("pump", queue.map((j) => j.name).join(","));
    if (sending) return;
    sending = true;
    while (queue.length) {
      const job = queue[0];
      try {
        const out = await rpc(job.name, job.args);
        queue.shift();
        if (job.resolve) job.resolve(out);
      } catch (e) {
        reportError(e);
        // a refused write (rights, missing room) won't get better: drop it
        // and take the server's version of the room; a network error is
        // tried again after a short wait
        const refused = e && e.code && /^(42501|P0002|22023|28000|23)/.test(e.code);
        if (refused) {
          queue.shift();
          if (job.reject) job.reject(e);
        } else {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
      }
      if (!queue.some((j) => j.code === job.code)) fetchRoom(job.code);
    }
    sending = false;
  }

  function cleanRoom(snap) {
    const room = { ...snap };
    META_KEYS.forEach((k) => delete room[k]);
    return room;
  }

  async function fetchRoom(code) {
    dlog("fetch", code, "queue", queue.length);
    if (queue.some((j) => j.code === code)) return; // fetched again once own writes are in
    try {
      const snap = await rpc("pn_get_room", { p_code: code });
      if (queue.some((j) => j.code === code)) return;
      if (!snap) {
        rooms[code] = null;
      } else {
        meta[code] = { hostUid: snap.hostUid, hostSeenAt: snap.hostSeenAt, updatedAt: snap.updatedAt, version: snap.version };
        const next = cleanRoom(snap);
        if (JSON.stringify(next) === JSON.stringify(rooms[code])) return;
        rooms[code] = next;
      }
      notify(code);
    } catch (e) {
      reportError(e);
    }
  }

  function scheduleFetch(code) {
    const f = followers[code];
    if (!f) return;
    clearTimeout(f.refetchTimer);
    f.refetchTimer = setTimeout(() => fetchRoom(code), 80);
  }

  // host heartbeat, or - for players - asking to take over a silent host
  function hostWatch(code) {
    const m = meta[code];
    if (!m || !uid) return;
    if (m.hostUid === uid) {
      rpc("pn_heartbeat", { p_code: code }).catch(() => {});
    } else if (rooms[code] && Object.values(rooms[code].players || {}).some((p) => p.owner === uid)) {
      const seen = m.hostSeenAt || 0;
      if (Date.now() - seen > HOST_STALE_S * 1000) {
        rpc("pn_claim_host", { p_code: code, p_stale_seconds: HOST_STALE_S })
          .then((won) => won && fetchRoom(code))
          .catch(() => {});
      } else {
        // refresh what we know about the host now and then
        rpc("pn_heartbeat", { p_code: code })
          .then((h) => h && meta[code] && (meta[code].hostSeenAt = h.hostSeenAt, meta[code].hostUid = h.hostUid))
          .catch(() => {});
      }
    }
  }

  function follow(code) {
    if (followers[code]) return;
    const f = (followers[code] = {});
    const ping = () => scheduleFetch(code);
    f.channel = client
      .channel("room-" + code)
      // the ping row only says "something changed"; the room itself comes
      // from pn_get_room, which hides other players' secret cards and fleets
      .on("postgres_changes", { event: "*", schema: "public", table: "room_pings", filter: "code=eq." + code }, ping)
      .on("postgres_changes", { event: "*", schema: "public", table: "players", filter: "room_code=eq." + code }, ping)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") ping();
      });
    f.poll = setInterval(ping, SYNC_POLL_MS);
    f.hostTimer = setInterval(() => hostWatch(code), HEARTBEAT_MS);
    setTimeout(() => hostWatch(code), 1500);
    fetchRoom(code);
  }

  function unfollow(code) {
    const f = followers[code];
    if (!f) return;
    clearInterval(f.poll);
    clearInterval(f.hostTimer);
    clearTimeout(f.refetchTimer);
    client.removeChannel(f.channel);
    delete followers[code];
  }

  // apply a change to the local copy now, then let subscribers redraw
  function local(code, fn) {
    const room = rooms[code];
    if (!room) return false;
    const before = JSON.stringify(room);
    const copy = JSON.parse(before);
    fn(copy);
    // nothing changed (e.g. the same score again): no redraw, like the
    // offline store - a redraw that writes the same thing can't loop
    if (JSON.stringify(copy) === before) return true;
    rooms[code] = copy;
    queueMicrotask(() => notify(code));
    return true;
  }

  function flushScores() {
    const batch = pendingScores;
    pendingScores = null;
    if (!batch) return;
    Object.entries(batch).forEach(([code, scores]) => enqueue(code, "pn_set_scores", { p_code: code, p_scores: scores }));
  }

  // ---------- the Store API ----------
  return {
    isRemote: true,
    init,
    get uid() {
      return uid;
    },
    hostUid(code) {
      return (meta[code] && meta[code].hostUid) || null;
    },
    // when anything last happened in the room: a move, or the host's screen
    // checking in (every few seconds while it is open)
    lastActivity(code) {
      const m = meta[code];
      return m ? Math.max(m.updatedAt || 0, m.hostSeenAt || 0) : 0;
    },
    isHost(code) {
      return !!uid && this.hostUid(code) === uid;
    },

    async createRoom(settings) {
      const code = await rpc("pn_create_room", { p_settings: settings || {} });
      return code;
    },

    // { exists, players: [{ id, name }] }
    async lookup(code) {
      return rpc("pn_lookup", { p_code: (code || "").toUpperCase() });
    },

    async joinRoom(code, name) {
      const id = await rpc("pn_join", { p_code: code, p_name: name });
      await fetchRoom(code); // so the first screen already lists us
      return id;
    },

    async claimPlayer(code, playerId) {
      const ok = await rpc("pn_claim_player", { p_code: code, p_player_id: playerId });
      await fetchRoom(code);
      return ok;
    },

    // the local copy, or null while it isn't loaded yet
    getRoom(code) {
      return rooms[code] || null;
    },

    // wait for the first copy of a room (null if we may not see it)
    async loadRoom(code) {
      const snap = await rpc("pn_get_room", { p_code: code });
      if (snap) {
        meta[code] = { hostUid: snap.hostUid, hostSeenAt: snap.hostSeenAt, updatedAt: snap.updatedAt, version: snap.version };
        rooms[code] = cleanRoom(snap);
      } else {
        rooms[code] = null;
      }
      return rooms[code];
    },

    // a server action whose outcome only the server can work out (e.g. a
    // Battleship shot); waits behind our own queued writes, then refreshes
    call(code, name, args) {
      return new Promise((resolve, reject) => {
        queue.push({ code, name, args, resolve, reject });
        pump();
      });
    },

    patchRoom(code, patch) {
      local(code, (r) => {
        Object.assign(r, patch);
      });
      enqueue(code, "pn_patch", { p_code: code, p_patch: patch });
    },

    removePlayer(code, playerId) {
      local(code, (r) => {
        delete r.players[playerId];
        Object.values(r.responses || {}).forEach((byPlayer) => byPlayer && delete byPlayer[playerId]);
      });
      enqueue(code, "pn_remove_player", { p_code: code, p_player_id: playerId });
    },

    resetScores(code) {
      local(code, (r) => Object.values(r.players).forEach((p) => (p.score = 0)));
      enqueue(code, "pn_reset_scores", { p_code: code });
    },

    setPlayerScore(code, playerId, score) {
      local(code, (r) => r.players[playerId] && (r.players[playerId].score = score));
      if (!pendingScores) {
        pendingScores = {};
        queueMicrotask(flushScores);
      }
      pendingScores[code] = pendingScores[code] || {};
      pendingScores[code][playerId] = score;
    },

    submitResponse(code, roundKey, playerId, value) {
      local(code, (r) => {
        r.responses[roundKey] = r.responses[roundKey] || {};
        r.responses[roundKey][playerId] = { value, submittedAt: Date.now() };
      });
      enqueue(code, "pn_submit", { p_code: code, p_key: roundKey, p_player_id: playerId, p_value: value === undefined ? null : value });
    },

    clearResponses(code, roundKey) {
      local(code, (r) => (r.responses[roundKey] = {}));
      enqueue(code, "pn_clear_responses", { p_code: code, p_key: roundKey });
    },

    // cb(room) now (if loaded) and on every change; returns unsubscribe
    subscribe(code, cb) {
      (listeners[code] = listeners[code] || new Set()).add(cb);
      follow(code);
      if (code in rooms) queueMicrotask(() => listeners[code] && listeners[code].has(cb) && cb(rooms[code] || null));
      return () => {
        const set = listeners[code];
        if (!set) return;
        set.delete(cb);
        // keep following briefly: app.js resubscribes on every full redraw
        setTimeout(() => {
          if (listeners[code] && listeners[code].size === 0) unfollow(code);
        }, 3000);
      };
    },
  };
})();
