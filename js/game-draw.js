/*
 * Snow Sketch (was Teken-het): Pictionary-style draw & guess, skribbl.io-inspired. One
 * player ("the artist") picks one of a few offered words and draws it
 * on their phone's canvas (in a color/size of their choosing); the
 * shared host screen and every other player's phone show the drawing
 * (polled, so a stroke or two of lag is normal) plus a letter-count
 * hint that fills in more as time runs out, and everyone else types
 * guesses. Faster correct guesses score more; the artist scores a
 * bonus for every correct guesser.
 *
 * round = {
 *   order,         // array of playerIds, captured once when the game starts
 *   playerIndex,   // whose turn it is to draw, index into `order`
 *   phase: "drawing" | "reveal",
 *   wordOptions,   // 2-3 candidate words offered to the artist this round
 *   startedAt,     // only used for the "round N / total" framing
 * }
 * settings.drawSeconds - how long a drawing round runs once a word is
 *   chosen (its own setting, separate from the generic settings.timerSeconds,
 *   because unlike a quiz question this game always needs a real
 *   countdown - hints and scoring both depend on one).
 *
 * responses keys:
 *   "draw_<i>_choice"   -> { [artistId]: { value: <chosen word>, submittedAt } }
 *       The moment this response appears IS the moment drawing starts -
 *       its submittedAt is the round's real "go" timestamp, so no
 *       separate started-drawing field is needed.
 *   "draw_<i>"          -> playerId -> { value: <current guess text>, submittedAt }
 *   "draw_<i>_strokes"  -> { [artistId]: { value: strokes } }
 *       strokes = array of two kinds of item, replayed in order by
 *       drawCanvas()'s redraw():
 *         - a pencil stroke: { points: [[x,y], ...], color, width }; x/y
 *           normalized 0..1 so the drawing looks the same on a phone
 *           screen and the big shared screen regardless of pixel size.
 *         - a bucket fill:   { type: "fill", x, y, color }; x/y normalized
 *           the same way. Replayed with an actual flood-fill algorithm
 *           (floodFill()) over the canvas pixels at redraw time, rather
 *           than stored as a filled region itself - so it stays correct
 *           even if earlier strokes are undone/added later and the
 *           region's shape changes.
 *
 * Drawing sync note: the player view re-renders fully on every room
 * change (same as every other game here), which would normally wipe
 * the canvas mid-stroke if someone else happens to submit something
 * at the same moment. To avoid that, this file sets a shared
 * `window.__pisteNightSuspendRender` flag while a stroke is actively
 * being drawn; app.js's render loop checks it before rebuilding the
 * screen. The flag always lives only in the drawing player's own
 * browser tab, so it never affects anyone else's view.
 */

(function () {
  let WORDS = [];
  trackLoad(fetch("data/draw-words-en.json")
    .then(jsonOrThrow)
    .then((data) => (WORDS = data)));

  // 13 hues x 2 shades (light row, dark row) - skribbl.io-style color
  // grid, laid out as a 13-column CSS grid so it wraps into exactly
  // those two rows regardless of screen size.
  const PALETTE = [
    "#ffffff", "#c1c1c1", "#ef130b", "#ff7100", "#ffe400", "#00cc00", "#00ff91",
    "#00b2ff", "#231fd3", "#a300ba", "#df69a7", "#ffac8e", "#a0623c",
    "#000000", "#505050", "#740b07", "#c23800", "#e8a200", "#0c5b00", "#00785a",
    "#00569e", "#0b1466", "#550069", "#873760", "#c97f5d", "#53311c",
  ];
  // Five brush widths, thinnest to thickest.
  const WIDTHS = [3, 6, 10, 16, 24];
  // "Sticky" tool selection: persists across re-renders within this one
  // browser tab (every render rebuilds the DOM from scratch, so this
  // can't live as local state inside a render function).
  let selectedColor = PALETTE[2]; // default to a visible red, not white-on-white
  let selectedWidth = WIDTHS[0];
  let selectedTool = "pencil"; // "pencil" | "bucket"

  function chooseKey(i) {
    return "draw_" + i + "_choice";
  }
  function roundKey(i) {
    return "draw_" + i;
  }
  function strokesKey(i) {
    return "draw_" + i + "_strokes";
  }

  // Word options never repeat within a game: words already offered are
  // skipped. Only when the list runs dry (it has 28 words, 3 per turn)
  // do offered-but-unchosen words come back, and chosen words only last.
  function sampleWords(n, shown, chosen) {
    const notIn = (list) => WORDS.filter((w) => !(list || []).includes(w));
    let pool = notIn(shown);
    if (pool.length < n) pool = notIn(chosen);
    if (pool.length < n) pool = WORDS.slice();
    pool = pool.slice();
    const out = [];
    for (let k = 0; k < n && pool.length; k++) {
      out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    return out;
  }

  function chosenWords(room) {
    const out = [];
    for (let k = 0; k <= room.round.playerIndex; k++) {
      Object.values(room.responses[chooseKey(k)] || {}).forEach((e) => e && e.value && out.push(e.value));
    }
    return out;
  }

  function hostStart(code) {
    const room = Store.getRoom(code);
    // random drawing order, so it isn't always the first person to join who starts
    const order = Object.keys(room.players);
    for (let k = order.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [order[k], order[j]] = [order[j], order[k]];
    }
    const wordOptions = sampleWords(3, [], []);
    Store.patchRoom(code, {
      gameType: "draw",
      phase: "playing",
      round: { order, playerIndex: 0, phase: "drawing", wordOptions, shownWords: wordOptions.slice(), startedAt: Date.now() },
    });
  }

  // next turn that still belongs to someone in the room (-1 = none left)
  function nextIndex(room, from) {
    const order = room.round.order;
    for (let j = from + 1; j < order.length; j++) if (room.players[order[j]]) return j;
    return -1;
  }
  function goTo(room, helpers, j) {
    if (j < 0) {
      helpers.endGame();
    } else {
      const nextOptions = sampleWords(3, room.round.shownWords, chosenWords(room));
      helpers.nextStep({
        round: {
          ...room.round,
          playerIndex: j,
          phase: "drawing",
          wordOptions: nextOptions,
          shownWords: (room.round.shownWords || []).concat(nextOptions),
          startedAt: Date.now(),
        },
      });
    }
    helpers.rerender();
  }

  function artistId(room) {
    return room.round.order[room.round.playerIndex];
  }

  // Forgiving guess check: case, spaces, hyphens, apostrophes and
  // accents don't matter, so "firetruck" = "Fire truck", "tshirt" = "T-shirt".
  function normalize(s) {
    return (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "");
  }

  // The artist's chosen-word response doubles as "has drawing actually
  // started yet" - until it exists, everyone's still on the word-pick step.
  function chosenEntry(room, i) {
    return (room.responses[chooseKey(i)] || {})[artistId(room)] || null;
  }

  function drawSeconds(room) {
    return room.settings.drawSeconds || 80;
  }

  // ---- hint mask (letter-count + progressive reveal, skribbl-style) ----

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h >>> 0;
  }
  function seededShuffle(n, seed) {
    let s = seed >>> 0;
    function rand() {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    }
    const arr = Array.from({ length: n }, (_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  // Deterministic from the word + a seed (the round's own start time),
  // so every client computes the identical reveal order independently -
  // no extra synced state needed for "which letters are hinted".
  function wordMask(word, frac, seed) {
    const letterIdx = [];
    for (let i = 0; i < word.length; i++) if (/[a-zA-Z]/.test(word[i])) letterIdx.push(i);
    const order = seededShuffle(letterIdx.length, hashStr(word + "|" + seed));
    const hintFrac = Math.min(0.5, frac * 0.6); // never give away more than half the letters
    const revealCount = Math.floor(letterIdx.length * hintFrac);
    const revealed = new Set(order.slice(0, revealCount).map((k) => letterIdx[k]));
    let out = "";
    for (let i = 0; i < word.length; i++) {
      out += /[a-zA-Z]/.test(word[i]) ? (revealed.has(i) ? word[i] : "_") : word[i];
    }
    return out;
  }

  // Ticks independently of the room-poll cycle so the hint visibly
  // fills in even when nothing else changes. One tracked interval per
  // tab, cleared defensively at the top of every render - same idiom
  // as app.js's own renderTimerBar.
  let hintInterval = null;
  function clearHintInterval() {
    if (hintInterval) {
      clearInterval(hintInterval);
      hintInterval = null;
    }
  }
  function renderHintMask(container, word, startedAt, seconds) {
    clearHintInterval();
    const el = document.createElement("div");
    el.className = "prompt";
    el.style.letterSpacing = "0.15em";
    el.style.fontSize = "1.4rem";
    container.appendChild(el);
    function tick() {
      const frac = Math.max(0, Math.min(1, (Date.now() - startedAt) / (seconds * 1000)));
      el.textContent = wordMask(word, frac, startedAt);
    }
    tick();
    hintInterval = setInterval(tick, 1000);
  }

  // ---- canvas ----

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  // Classic stack-based flood fill over the canvas's actual pixels,
  // starting at (xNorm, yNorm) (0..1, same normalized coords as stroke
  // points) and replacing every connected same-ish color with fillHex.
  // A tolerance is needed rather than an exact match because stroke
  // edges are anti-aliased, which would otherwise leave a thin un-filled
  // halo around every line bordering the fill.
  function floodFill(ctx, canvas, xNorm, yNorm, fillHex) {
    const w = canvas.width;
    const h = canvas.height;
    const x0 = Math.round(xNorm * w);
    const y0 = Math.round(yNorm * h);
    if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return;

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const startI = (y0 * w + x0) * 4;
    const startR = data[startI];
    const startG = data[startI + 1];
    const startB = data[startI + 2];
    const fill = hexToRgb(fillHex);
    if (startR === fill.r && startG === fill.g && startB === fill.b) return; // already that color

    const TOL = 48;
    const TOL2 = TOL * TOL;
    function matches(i) {
      const dr = data[i] - startR;
      const dg = data[i + 1] - startG;
      const db = data[i + 2] - startB;
      return dr * dr + dg * dg + db * db <= TOL2;
    }

    const visited = new Uint8Array(w * h);
    const stack = [x0, y0];
    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const vi = y * w + x;
      if (visited[vi]) continue;
      const i = vi * 4;
      if (!matches(i)) continue;
      visited[vi] = 1;
      data[i] = fill.r;
      data[i + 1] = fill.g;
      data[i + 2] = fill.b;
      data[i + 3] = 255;
      stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // Shared canvas renderer for both the read-only (host/guessers) and
  // interactive (artist) views. The canvas is always painted with a
  // literal white background first - a real drawing surface, not
  // themed to this (dark) app chrome, so strokes of any color stay
  // legible regardless of the app's own light/dark styling.
  function drawCanvas(strokes, interactive, onStrokeComplete) {
    const wrap = document.createElement("div");
    wrap.className = "draw-canvas-wrap";
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 400;
    wrap.appendChild(canvas);
    const ctx = canvas.getContext("2d");

    function paintStroke(stroke) {
      if (stroke.points.length < 2) return;
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(stroke.points[0][0] * canvas.width, stroke.points[0][1] * canvas.height);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i][0] * canvas.width, stroke.points[i][1] * canvas.height);
      }
      ctx.stroke();
    }
    function paintItem(item) {
      if (item.type === "fill") {
        floodFill(ctx, canvas, item.x, item.y, item.color);
      } else {
        paintStroke(item);
      }
    }
    function redraw() {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      strokes.forEach(paintItem);
    }
    redraw();

    if (interactive) {
      canvas.style.touchAction = "none";
      let current = null;
      let safetyTimer = null;

      function toLocal(e) {
        const rect = canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width;
        const y = (e.clientY - rect.top) / rect.height;
        return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
      }
      function finish() {
        if (safetyTimer) {
          clearTimeout(safetyTimer);
          safetyTimer = null;
        }
        window.__pisteNightSuspendRender = false;
        if (current && current.points.length > 1) {
          strokes.push(current);
          current = null;
          onStrokeComplete(strokes);
        } else {
          current = null;
        }
      }
      canvas.addEventListener("pointerdown", (e) => {
        if (selectedTool === "bucket") {
          // A fill is one instantaneous action, not a drag - no need for
          // the suspend-render flag (nothing mid-gesture to protect).
          const pt = toLocal(e);
          strokes.push({ type: "fill", x: pt[0], y: pt[1], color: selectedColor });
          redraw();
          onStrokeComplete(strokes);
          return;
        }
        canvas.setPointerCapture(e.pointerId);
        window.__pisteNightSuspendRender = true;
        // Safety net: if a pointerup/cancel is ever missed (stray
        // browser quirk), don't leave the whole app's sync suspended.
        safetyTimer = setTimeout(() => {
          window.__pisteNightSuspendRender = false;
        }, 8000);
        current = { color: selectedColor, width: selectedWidth, points: [toLocal(e)] };
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!current) return;
        const pt = toLocal(e);
        const prev = current.points[current.points.length - 1];
        ctx.strokeStyle = current.color;
        ctx.lineWidth = current.width;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(prev[0] * canvas.width, prev[1] * canvas.height);
        ctx.lineTo(pt[0] * canvas.width, pt[1] * canvas.height);
        ctx.stroke();
        current.points.push(pt);
      });
      canvas.addEventListener("pointerup", finish);
      canvas.addEventListener("pointercancel", finish);
    }

    return { wrap, redraw };
  }

  const UNDO_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/>' +
    '<path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
  const TRASH_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/>' +
    '<path d="M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/><path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>';
  const PENCIL_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  const BUCKET_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1.4 9.1A2 2 0 0 1 15.6 19H8.4a2 2 0 0 1-2-1.9L5 8Z"/>' +
    '<path d="M7 8 10 3h4l3 5"/><path d="M10.2 12.8c0 1 .8 1.9 1.8 1.9s1.8-.9 1.8-1.9-1.8-3-1.8-3-1.8 2-1.8 3Z"/></svg>';
  const SIZE_LABEL_KEYS = ["thinnest", "thin", "medium", "thick", "thickest"];

  function drawToolbar(strokes, canvasHandle, persist) {
    const bar = document.createElement("div");
    bar.className = "draw-toolbar";

    // Full-width color grid: 13 columns x 2 rows, skribbl.io-style.
    const swatches = document.createElement("div");
    swatches.className = "draw-swatches";
    function refreshSwatches() {
      Array.from(swatches.children).forEach((sw, idx) => {
        sw.className = "color-swatch" + (PALETTE[idx] === selectedColor ? " selected" : "");
      });
    }
    PALETTE.forEach((color) => {
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "color-swatch" + (color === selectedColor ? " selected" : "");
      sw.style.background = color;
      sw.title = color;
      sw.onclick = () => {
        selectedColor = color;
        refreshSwatches();
      };
      swatches.appendChild(sw);
    });
    bar.appendChild(swatches);

    const row = document.createElement("div");
    row.className = "draw-toolbar-row";

    // Pencil / bucket tool select - a canvas tap either draws (pencil)
    // or flood-fills the region it lands in (bucket).
    const toolGroup = document.createElement("div");
    toolGroup.style.cssText = "display:flex;gap:0.4rem;";
    function refreshTools() {
      Array.from(toolGroup.children).forEach((btn) => {
        const isSelected = btn.dataset.tool === selectedTool;
        btn.className = "btn secondary icon-btn" + (isSelected ? " selected" : "");
      });
    }
    [
      ["pencil", PENCIL_ICON, t("games.draw.pencilTool")],
      ["bucket", BUCKET_ICON, t("games.draw.bucketTool")],
    ].forEach(([toolName, icon, label]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.tool = toolName;
      btn.className = "btn secondary icon-btn" + (selectedTool === toolName ? " selected" : "");
      btn.title = label;
      btn.setAttribute("aria-label", label);
      btn.innerHTML = icon;
      btn.onclick = () => {
        selectedTool = toolName;
        refreshTools();
      };
      toolGroup.appendChild(btn);
    });
    row.appendChild(toolGroup);

    // Five brush-width dots (thinnest to thickest), sized proportionally.
    const sizes = document.createElement("div");
    sizes.className = "draw-sizes";
    function refreshSizes() {
      Array.from(sizes.children).forEach((btn, idx) => {
        btn.className = "size-btn" + (WIDTHS[idx] === selectedWidth ? " selected" : "");
      });
    }
    WIDTHS.forEach((w, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "size-btn" + (w === selectedWidth ? " selected" : "");
      btn.title = t("games.draw." + SIZE_LABEL_KEYS[idx]);
      const dot = document.createElement("span");
      dot.className = "size-dot";
      const d = Math.round(6 + w) + "px";
      dot.style.width = d;
      dot.style.height = d;
      btn.appendChild(dot);
      btn.onclick = () => {
        selectedWidth = w;
        refreshSizes();
      };
      sizes.appendChild(btn);
    });
    row.appendChild(sizes);

    const iconRow = document.createElement("div");
    iconRow.style.cssText = "display:flex;gap:0.5rem;";

    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "btn secondary icon-btn";
    undoBtn.title = t("games.draw.undo");
    undoBtn.setAttribute("aria-label", t("games.draw.undo"));
    undoBtn.innerHTML = UNDO_ICON;
    undoBtn.onclick = () => {
      strokes.pop();
      canvasHandle.redraw();
      persist(strokes);
    };
    iconRow.appendChild(undoBtn);

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn secondary icon-btn";
    clearBtn.title = t("games.draw.clear");
    clearBtn.setAttribute("aria-label", t("games.draw.clear"));
    clearBtn.innerHTML = TRASH_ICON;
    clearBtn.onclick = () => {
      strokes.length = 0;
      canvasHandle.redraw();
      persist(strokes);
    };
    iconRow.appendChild(clearBtn);

    row.appendChild(iconRow);
    bar.appendChild(row);

    return bar;
  }

  // Shared "who's guessed what" feed, shown to host and guessers alike
  // (skribbl shows everyone's guesses so people can see near-misses
  // scroll by) - but a correct guess is redacted to "<name> guessed
  // it!" everywhere, never echoing the actual word back out.
  function guessList(room, i, word) {
    const resp = room.responses[roundKey(i)] || {};
    const total = Math.max(Object.keys(room.players).length - 1, 0);
    const wrap = document.createElement("div");
    wrap.className = "stack";
    wrap.style.marginTop = "0.75rem";
    const note = document.createElement("p");
    note.className = "center-note";
    note.style.padding = "0.25rem 0";
    note.textContent = `${Object.keys(resp).length} / ${total} ${t("games.draw.guessedLabel")}`;
    wrap.appendChild(note);
    Object.entries(resp).forEach(([pid, r]) => {
      const p = room.players[pid];
      if (!p) return;
      const correct = normalize(r.value) === normalize(word);
      const card = document.createElement("div");
      card.className = "answer-card";
      card.textContent = correct ? p.name + ": ✓ " + t("games.draw.guessedIt") : p.name + ": " + r.value;
      wrap.appendChild(card);
    });
    return wrap;
  }

  // Pre-game rules screen (see app.js) - same duration picker as
  // drawDurationControl below, just set once before the game starts
  // instead of mid-round.
  function renderRules(container, settings, rerender) {
    container.innerHTML = "";
    const options = [60, 80, 100, 120];
    const row = document.createElement("div");
    row.className = "card";
    const label = document.createElement("div");
    label.className = "field-label";
    label.textContent = t("games.draw.durationLabel");
    row.appendChild(label);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;";
    options.forEach((secs) => {
      const active = (settings.drawSeconds || 80) === secs;
      const b = document.createElement("button");
      b.className = "btn" + (active ? "" : " secondary");
      b.style.cssText = "padding:0.5rem 0.8rem;font-size:0.85rem;";
      b.textContent = secs + "s";
      b.onclick = () => {
        settings.drawSeconds = secs;
        rerender();
      };
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    container.appendChild(row);
  }

  function drawDurationControl(room, helpers) {
    const options = [60, 80, 100, 120];
    const row = document.createElement("div");
    row.className = "card";
    row.style.marginBottom = "1rem";
    const label = document.createElement("div");
    label.className = "field-label";
    label.textContent = t("games.draw.durationLabel");
    row.appendChild(label);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.5rem;";
    options.forEach((secs) => {
      const active = drawSeconds(room) === secs;
      const b = document.createElement("button");
      b.className = "btn" + (active ? "" : " secondary");
      b.style.cssText = "padding:0.5rem 0.8rem;font-size:0.85rem;";
      b.textContent = secs + "s";
      b.onclick = () => {
        helpers.nextStep({ settings: { ...room.settings, drawSeconds: secs } });
        helpers.rerender();
      };
      btnRow.appendChild(b);
    });
    row.appendChild(btnRow);
    return row;
  }

  function renderHost(container, room, helpers) {
    clearHintInterval();
    const i = room.round.playerIndex;
    const artist = room.players[artistId(room)];
    container.innerHTML = "";
    // the artist was removed: skip to the next one
    if (!artist) return goTo(room, helpers, nextIndex(room, i));

    container.appendChild(drawDurationControl(room, helpers));

    const stage = document.createElement("div");
    stage.className = "host-stage";
    stage.dataset.accent = "teal";
    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.style.padding = "0";
    kicker.textContent = t("common.round") + " " + (i + 1) + " / " + room.round.order.length;
    stage.appendChild(kicker);
    const promptEl = document.createElement("div");
    promptEl.className = "prompt";
    promptEl.style.fontSize = "1.6rem";
    promptEl.textContent = (artist ? artist.name : "") + t("games.draw.artistTurn");
    stage.appendChild(promptEl);
    container.appendChild(stage);

    const entry = chosenEntry(room, i);
    const strokes = ((room.responses[strokesKey(i)] || {})[artistId(room)] || {}).value || [];
    container.appendChild(drawCanvas(strokes, false).wrap);

    if (room.round.phase === "drawing") {
      if (!entry) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("games.draw.waitingForChoice");
        container.appendChild(note);
        return;
      }

      const seconds = drawSeconds(room);
      const maskHolder = document.createElement("div");
      container.appendChild(maskHolder);
      renderHintMask(maskHolder, entry.value, entry.submittedAt, seconds);

      container.appendChild(guessList(room, i, entry.value));
      const reveal = () => {
        const word = entry.value;
        const guesses = room.responses[roundKey(i)] || {};
        const awards = {};
        let correctCount = 0;
        const durationMs = seconds * 1000;
        Object.entries(guesses).forEach(([pid, r]) => {
          if (normalize(r.value) === normalize(word)) {
            const frac = Math.max(0, Math.min(1, (r.submittedAt - entry.submittedAt) / durationMs));
            awards[pid] = Math.round(100 - 60 * frac); // faster guess, more points
            correctCount++;
          }
        });
        if (correctCount > 0) {
          awards[artistId(room)] = (awards[artistId(room)] || 0) + correctCount * 20;
        }
        helpers.awardPoints(awards);
        helpers.nextStep({ round: { ...room.round, phase: "reveal" } });
        helpers.rerender();
      };
      renderTimerBar(container, entry.submittedAt, seconds, reveal, "skier");

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "1rem";
      btn.textContent = t("games.draw.reveal");
      btn.onclick = reveal;
      btn.dataset.auto = "collect";
      {
        // everyone except the artist has guessed the word
        const guessers = Object.keys(room.players).length - 1;
        const right = Object.values(room.responses[roundKey(i)] || {}).filter((r) => normalize(r.value) === normalize(entry.value)).length;
        if (guessers > 0 && right >= guessers) btn.dataset.ready = "1";
      }
      container.appendChild(btn);
      return;
    }

    // reveal
    stage.appendChild(confettiBurst());
    const word = entry ? entry.value : "...";
    const wordEl = document.createElement("p");
    wordEl.className = "center-note pop-in";
    wordEl.style.fontSize = "1.2rem";
    wordEl.textContent = t("games.draw.theWordWas") + " " + word;
    container.appendChild(wordEl);

    const guesses = room.responses[roundKey(i)] || {};
    const list = document.createElement("div");
    list.className = "stack";
    Object.entries(guesses).forEach(([pid, r]) => {
      const p = room.players[pid];
      if (!p) return;
      const correct = normalize(r.value) === normalize(word);
      const card = document.createElement("div");
      card.className = "answer-card";
      card.textContent = p.name + ": " + r.value + (correct ? "  ✓" : "");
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
    btn.textContent = isLast ? t("common.playAgain") : t("games.draw.nextArtist");
    if (!isLast) btn.dataset.auto = "next";
    btn.onclick = () => goTo(room, helpers, next);
    container.appendChild(btn);
  }

  // live-update state for a guesser who is typing (see renderPlayer)
  let guessDraft = { key: null, text: "" };
  let liveUnsub = null;
  let blurTimer = null;
  function stopLive() {
    clearTimeout(blurTimer);
    if (!liveUnsub) return false;
    liveUnsub();
    liveUnsub = null;
    window.__pisteNightSuspendRender = false;
    return true;
  }

  function renderPlayer(container, room, playerId, helpers) {
    clearHintInterval();
    stopLive();
    const i = room.round.playerIndex;
    const isArtist = playerId === artistId(room);
    container.innerHTML = "";

    const kicker = document.createElement("p");
    kicker.className = "center-note";
    kicker.textContent = t("common.round") + " " + (i + 1);
    container.appendChild(kicker);

    const entry = chosenEntry(room, i);

    if (room.round.phase === "drawing") {
      if (isArtist) {
        if (!entry) {
          const note = document.createElement("p");
          note.className = "center-note";
          note.textContent = t("games.draw.chooseWordPrompt");
          container.appendChild(note);
          const grid = document.createElement("div");
          grid.className = "option-grid";
          (room.round.wordOptions || []).forEach((w) => {
            const b = document.createElement("button");
            b.className = "option-btn";
            b.textContent = w;
            b.onclick = () => helpers.submit(chooseKey(i), w);
            grid.appendChild(b);
          });
          container.appendChild(grid);
          return;
        }

        const label = document.createElement("p");
        label.className = "center-note";
        label.style.padding = "0.5rem 0";
        label.textContent = t("games.draw.yourWord");
        container.appendChild(label);
        const wordEl = document.createElement("div");
        wordEl.className = "prompt";
        wordEl.style.fontSize = "1.8rem";
        wordEl.textContent = entry.value;
        container.appendChild(wordEl);

        // The same array instance is drawn onto, then handed back
        // whole every time a stroke finishes - see drawCanvas() above.
        const strokes = (((room.responses[strokesKey(i)] || {})[playerId] || {}).value || []).slice();
        const persist = (updated) => helpers.submit(strokesKey(i), updated);
        const canvasHandle = drawCanvas(strokes, true, persist);
        container.appendChild(canvasHandle.wrap);
        container.appendChild(drawToolbar(strokes, canvasHandle, persist));
        renderTimerBar(container, entry.submittedAt, drawSeconds(room), undefined, "skier");
        return;
      }

      if (!entry) {
        const note = document.createElement("p");
        note.className = "center-note";
        note.textContent = t("games.draw.waitingForChoice");
        container.appendChild(note);
        return;
      }

      const seconds = drawSeconds(room);
      // a private copy the live updater below can refill in place
      const strokes = (((room.responses[strokesKey(i)] || {})[artistId(room)] || {}).value || []).slice();
      const canvasHandle = drawCanvas(strokes, false);
      container.appendChild(canvasHandle.wrap);

      const maskHolder = document.createElement("div");
      container.appendChild(maskHolder);
      renderHintMask(maskHolder, entry.value, entry.submittedAt, seconds);
      renderTimerBar(container, entry.submittedAt, seconds, undefined, "skier");

      const mine = (room.responses[roundKey(i)] || {})[playerId];
      const alreadyCorrect = mine && normalize(mine.value) === normalize(entry.value);

      let guessListEl = guessList(room, i, entry.value);
      container.appendChild(guessListEl);

      if (alreadyCorrect) {
        const note2 = document.createElement("p");
        note2.className = "center-note";
        note2.textContent = t("games.draw.youGotIt");
        container.appendChild(note2);
        return;
      }

      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 40;
      input.placeholder = t("games.draw.guessPlaceholder");
      input.style.marginTop = "0.75rem";
      const draftKey = room.code + ":" + roundKey(i);
      if (guessDraft.key === draftKey) input.value = guessDraft.text;
      else if (mine) input.value = mine.value;
      container.appendChild(input);

      const btn = document.createElement("button");
      btn.className = "btn full";
      btn.style.marginTop = "0.5rem";
      btn.textContent = t("games.draw.guessSubmit");
      const send = () => {
        const val = input.value.trim();
        if (!val) return;
        stopLive();
        guessDraft = { key: null, text: "" };
        helpers.submit(roundKey(i), val);
      };
      btn.onclick = send;
      container.appendChild(btn);

      // While a guesser is typing, a full re-render would wipe the text and
      // close the keyboard on every new stroke. So while the field has
      // focus we pause the app's re-render and only refresh the drawing and
      // the "x / y guessed" line in place. Anything else (round over, next
      // artist, game ended) drops back to a normal re-render.
      input.oninput = () => (guessDraft = { key: draftKey, text: input.value });
      input.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          send();
        }
      };
      input.onfocus = () => {
        clearTimeout(blurTimer);
        if (liveUnsub) return;
        window.__pisteNightSuspendRender = true;
        liveUnsub = Store.subscribe(room.code, (r) => {
          const still =
            r && r.phase === "playing" && r.gameType === "draw" && r.round &&
            r.round.playerIndex === i && r.round.phase === "drawing";
          if (!still) {
            stopLive();
            render();
            return;
          }
          const fresh = ((r.responses[strokesKey(i)] || {})[artistId(r)] || {}).value || [];
          strokes.length = 0;
          fresh.forEach((x) => strokes.push(x));
          canvasHandle.redraw();
          const nextList = guessList(r, i, entry.value);
          guessListEl.replaceWith(nextList);
          guessListEl = nextList;
        });
      };
      // delay, so a tap on "Guess" still lands before we redraw everything
      input.onblur = () => {
        blurTimer = setTimeout(() => {
          if (stopLive()) render();
        }, 350);
      };
      return;
    }

    // reveal
    const word = entry ? entry.value : "...";
    const strokes = ((room.responses[strokesKey(i)] || {})[artistId(room)] || {}).value || [];
    container.appendChild(drawCanvas(strokes, false).wrap);

    if (isArtist) {
      const guesses = room.responses[roundKey(i)] || {};
      const correctCount = Object.values(guesses).filter((r) => normalize(r.value) === normalize(word)).length;
      const note = document.createElement("p");
      note.className = "center-note";
      note.style.marginTop = "1rem";
      note.textContent =
        correctCount > 0 ? correctCount + " " + t("games.draw.guessedLabel") + "!" : t("games.draw.fooledNobody");
      container.appendChild(note);
      return;
    }
    const mine = (room.responses[roundKey(i)] || {})[playerId];
    const correct = mine && normalize(mine.value) === normalize(word);
    const note = document.createElement("p");
    note.className = "center-note";
    note.style.marginTop = "1rem";
    note.textContent = correct ? t("games.draw.youGotIt") : t("games.draw.theWordWas") + " " + word;
    container.appendChild(note);
  }

  // who the shared screen is still waiting on (app.js shows "Waiting for: …")
  function waitingFor(room) {
    const r = room.round;
    if (!r) return [];
    const missing = (key, ids) => ids.filter((id) => room.players[id] && !(room.responses[key] || {})[id]);
    const everyone = Object.keys(room.players);
    const artist = artistId(room);
    if (r.phase !== "drawing") return [];
    const entry = chosenEntry(room, r.playerIndex);
    if (!entry) return room.players[artist] ? [artist] : [];
    const right = (id) => {
      const g = (room.responses[roundKey(r.playerIndex)] || {})[id];
      return g && normalize(g.value) === normalize(entry.value);
    };
    return everyone.filter((id) => id !== artist && !right(id));
  }

  Games.draw = {
    revealOnPhones: true, // app.js shows the results on every phone too
    waitingFor,
    id: "draw",
    meta: () => ({
      title: t("games.draw.title"),
      subtitle: t("games.draw.subtitle"),
      difficulty: t("games.draw.difficulty"),
      markerColor: "teal",
    }),
    hostStart,
    renderHost,
    renderPlayer,
    renderRules,
  };
})();
