(() => {
  'use strict';

  const STORE = 'myaudiotwin.v2';
  const FORM_STEPS = ['cards', 'you'];
  const ORDER = ['intro', ...FORM_STEPS, 'results'];
  const FIELDS = [
    'bridge_artist_a', 'bridge_artist_b', 'connected_song', 'shared_artist_count', 'shared_genre', 'shared_listening_age_decade', 'connected_song_plays',
    'twin_city', 'twin_age', 'twin_sign', 'my_age', 'my_sign', 'my_city', 'display_name', 'contact',
  ];
  const NUMERIC = new Set(['shared_artist_count', 'shared_listening_age_decade', 'connected_song_plays', 'twin_age', 'my_age']);

  // Anonymous funnel events for Tag Manager. Event names only: no personal data.
  const track = (event) => { (window.dataLayer = window.dataLayer || []).push({ event }); };

  const $ = (s) => document.querySelector(s);
  const form = $('#story');
  const nav = $('#nav');
  const nextBtn = $('#next');
  const progress = $('#progress');
  const errorBox = $('#error');
  const results = $('#results');
  const steps = Object.fromEntries([...document.querySelectorAll('.step')].map((s) => [s.dataset.step, s]));

  let current = 'intro';
  let saved = load(); // { id, token, data } — the token is this browser's key to the profile

  function load() {
    try { return JSON.parse(localStorage.getItem(STORE)) || null; } catch { return null; }
  }
  function persist() {
    try {
      if (saved) localStorage.setItem(STORE, JSON.stringify(saved));
      else localStorage.removeItem(STORE);
    } catch { /* private mode: carry on without persistence */ }
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function halo(text, cls) {
    const h = el('span', `halo ${cls || ''}`.trim());
    h.append(el('span', '', text));
    return h;
  }
  function button(label, cls, onClick) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  const initials = (name) =>
    [...String(name).trim()].filter((c) => /[\p{L}\p{N}]/u.test(c)).slice(0, 1).join('').toUpperCase() || '?';

  // Card fields are all optional: a blank simply means the card didn't show it.
  function setSkipped(input, skipped) {
    input.disabled = skipped;
    if (skipped) input.value = '';
  }

  // The whole connected screen: some people never get one. The twin card alone is enough.
  const SKIP_ALL_LABEL = "Didn't get this screen? Skip";
  function setConnectedSkipped(skipped) {
    const box = $('#connected-fields');
    const btn = $('#skip-connected');
    box.hidden = skipped;
    btn.classList.toggle('on', skipped);
    btn.setAttribute('aria-pressed', String(skipped));
    btn.textContent = skipped ? "Skipped. I do have this screen" : SKIP_ALL_LABEL;
    for (const input of box.querySelectorAll('[data-skip]')) setSkipped(input, skipped);
    if (skipped) showError('');
  }

  function setUpSkips() {
    $('#skip-connected').addEventListener('click', () => {
      const skip = !$('#connected-fields').hidden;
      setConnectedSkipped(skip);
      if (skip) track('connected_skipped');
    });
  }
  // Mirrors hasEnough() in lib/match.js: bridge artists, or location plus two more twin details.
  function hasEnough(d) {
    if (d.bridge_artist_a && d.bridge_artist_b) return true;
    if (!d.twin_city) return false;
    const others = (d.twin_city.split(',').filter((s) => s.trim()).length > 1 ? 1 : 0) + (d.twin_age !== null ? 1 : 0) + (d.twin_sign ? 1 : 0);
    return others >= 2;
  }

  function showError(msg) {
    errorBox.textContent = msg || '';
    errorBox.hidden = !msg;
    if (msg) errorBox.scrollIntoView({ block: 'center' });
  }

  function show(name) {
    current = name;
    showError('');
    for (const [k, s] of Object.entries(steps)) s.hidden = k !== name;
    const i = FORM_STEPS.indexOf(name);
    const inForm = i !== -1;
    nav.hidden = !inForm;
    progress.hidden = !inForm;
    progress.setAttribute('aria-valuenow', String(Math.max(0, i + 1)));
    [...progress.children].forEach((seg, n) => seg.classList.toggle('done', inForm && n <= i));
    nextBtn.setAttribute('aria-label', name === 'you' ? 'Find my twin' : 'Next');
    window.scrollTo(0, 0);
  }

  function validStep(name) {
    for (const input of steps[name].querySelectorAll('input:not([type="file"]), select')) {
      if (input.type !== 'checkbox' && input.tagName === 'INPUT') input.value = input.value.trim();
      if (!input.checkValidity()) { input.reportValidity(); return false; }
    }
    if (name === 'cards' && !hasEnough(readForm())) { showError('Add a couple more details so we can match you.'); return false; }
    return true;
  }

  function readForm() {
    const fd = new FormData(form);
    const data = {};
    for (const k of FIELDS) {
      const v = String(fd.get(k) ?? '').trim();
      data[k] = NUMERIC.has(k) ? (v === '' ? null : Number(v)) : v;
    }
    return data;
  }
  function fillForm(data) {
    setConnectedSkipped(false);
    for (const input of form.querySelectorAll('[data-skip]')) setSkipped(input, false);
    for (const k of FIELDS) form.elements[k].value = data?.[k] ?? '';
    form.elements.consent.checked = !!data;
  }

  // Front page: scrolling totals of who is still waiting. Purely decorative, fails silently.
  async function loadTicker() {
    try {
      const res = await fetch('/api/waiting');
      if (!res.ok) return;
      const data = await res.json();
      const lines = [[data.total, 'people have joined so far'], [data.waiting, 'are still waiting for their twin'], ...data.lines]
        .filter((l) => l[0] > 0);
      if (lines.length < 3) return;
      // Keep the two totals first, shuffle the rest so every visit reads differently.
      const rest = lines.slice(2);
      for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
      const all = [...lines.slice(0, 2), ...rest];
      const track = $('#ticker .ticker-track');
      // Two copies back to back, so the loop has no seam.
      for (let copy = 0; copy < 2; copy++) {
        for (const [n, text] of all) {
          const span = document.createElement('span');
          const b = document.createElement('b');
          b.textContent = Number(n).toLocaleString();
          span.append(b, ' ' + text);
          if (copy) span.setAttribute('aria-hidden', 'true');
          track.append(span);
        }
      }
      track.style.setProperty('--ticker-time', all.length * 4 + 's');
      $('#ticker').hidden = false;
    } catch { /* no ticker */ }
  }

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(saved?.token ? { Authorization: `Bearer ${saved.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status });
    return data;
  }

  async function submit() {
    const data = readForm();
    nextBtn.disabled = true;
    try {
      if (saved?.id) {
        try {
          await api('PUT', `/api/profiles/${saved.id}`, data);
          saved.data = data;
        } catch (err) {
          if (err.status !== 401) throw err;
          saved = null; // profile vanished server-side: start fresh
        }
      }
      if (!saved) {
        const created = await api('POST', '/api/profiles', data);
        saved = { id: created.id, token: created.token, data };
      }
      persist();
      track('profile_saved');
      show('results');
      await loadMatches();
    } catch (err) {
      showError(err.message);
    } finally {
      nextBtn.disabled = false;
    }
  }

  // ---------- screenshot reader ----------
  // First choice: the server reads the cards with a vision model (handles any wording).
  // Fallback: read them on this device with tesseract.js when the server reader is unavailable.
  const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
  const CARD_REQUIRED = ['twin_city', 'twin_age', 'twin_sign'];

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('reader failed to load'));
      document.head.append(s);
    });
  }

  // Downscale to a small JPEG before sending: a phone screenshot is far bigger than the reader needs.
  async function toJpegBase64(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82).split(',')[1];
  }

  async function readOnServer(files) {
    const images = await Promise.all(files.map(toJpegBase64));
    const { fields } = await api('POST', '/api/read-cards', { images });
    return fields;
  }

  // Light text on a dark, grainy card -> clean black text on white, which OCR reads far better.
  async function prepImage(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(2.5, Math.max(1, 1700 / bmp.width));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(d[i], d[i + 1], d[i + 2]) > 150 ? 0 : 255;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  // Pull whatever we can recognise out of OCR text. The cards use several phrasings, so these
  // match on the stable part of each sentence and ignore filler ("Parallel lives.", "without missing a beat").
  function parseShot(raw) {
    const out = {};
    const lines = raw.split(/\n/).map((s) => s.replace(/[|_~`*]/g, ' ').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()).filter(Boolean);
    const flat = lines.join(' ');
    const tidy = (s) => s.replace(/^[^\p{L}\p{N}(]+|[^\p{L}\p{N}?!.)]+$/gu, '').trim();
    let m;

    // "We both jump from X to Y without missing a beat." / "You two hop from X to Y. Parallel lives."
    // Y ends at known filler or at the start of the next sentence the cards use.
    if ((m = /\b(?:jump|hop|go|leap|skip|bounce|move|switch)\w* from (.+?) to (.+?)(?=\s+without missing|\s+like it|\.?\s+Parallel lives|\.\s+(?:\d+ of|You share|We share|We each|You each)|\.?\s*$)/i.exec(flat))
      || (m = /\bfrom (.+?) to (.+?)(?=\s+without missing|\.?\s+Parallel lives|\.\s+(?:\d+ of|You share|We share|We each|You each)|\.?\s*$)/i.exec(flat))) {
      out.bridge_artist_a = tidy(m[1]);
      out.bridge_artist_b = tidy(m[2]).replace(/\.$/, '');
    }
    if ((m = /(\d+) of (?:our|your) top artists/i.exec(flat)) || (m = /overlap(?:s|ped)? (?:with|on|in) (\d+) top artists/i.exec(flat))) out.shared_artist_count = m[1];
    // Wrapped's "listening age" decade for the pair. Never a person's real age.
    if ((m = /listening ages? (?:are|is|were) both in (?:the|your|their|our) (\d{2})s/i.exec(flat))) out.shared_listening_age_decade = m[1];
    if ((m = /share (.+?) as (?:a|your|our) top genre/i.exec(flat))) out.shared_genre = tidy(m[1]);
    // "(We|You) each played SONG by ARTIST [more than] N times"
    if ((m = /each played (.+?) by .+? (?:more than |over )?(\d+) times?/i.exec(flat)) || (m = /each played (.+?) (?:more than |over )?(\d+) times?/i.exec(flat))) {
      out.connected_song = tidy(m[1]);
      out.connected_song_plays = m[2];
    }

    // "Located close to:" / "Your audio twin is close to" -> the rest of that line, or the next line
    const at = lines.findIndex((l) => /\b(?:close to|located (?:near|in)|is near)\b/i.test(l));
    if (at !== -1) {
      const city = tidy(lines[at].replace(/.*\b(?:close to|located (?:near|in)|is near):?/i, '')) || tidy(lines[at + 1] || '');
      if (city) out.twin_city = city;
      const sign = SIGNS.find((s) => new RegExp(`\\b${s}\\b`, 'i').test(flat));
      if (sign) out.twin_sign = sign;
      const age = lines.findIndex((l) => /\bage\b/i.test(l) && !/listening age/i.test(l));
      if (age !== -1 && ((m = /\bage:?\s*(\d{2})\b/i.exec(lines[age])) || (m = /\b(\d{2})\b/.exec(lines[age + 1] || '')))) out.twin_age = m[1];
    }
    return out;
  }

  async function readOnDevice(files) {
    await loadScript(TESSERACT);
    const worker = await window.Tesseract.createWorker('eng');
    let found = {};
    let seen = '';
    try {
      for (const file of files) {
        const { data } = await worker.recognize(await prepImage(file));
        seen += data.text + '\n';
        found = { ...found, ...parseShot(data.text) };
      }
    } finally {
      worker.terminate();
    }
    // Tell the server what the fallback could not find (text only, never the image).
    const missing = CARD_REQUIRED.filter((k) => !found[k]);
    if (missing.length) {
      api('POST', '/api/parse-log', { missing: Object.keys(found).length ? missing : ['unrecognized_card'], detail: seen.slice(0, 1500) }).catch(() => {});
    }
    return found;
  }

  async function readShots(files, status) {
    status.classList.remove('ok');
    status.textContent = 'Reading…';
    let found;
    try {
      found = await readOnServer(files);
    } catch {
      try { found = await readOnDevice(files); }
      catch { status.textContent = "Couldn't read that right now. Type it in below."; return; }
    }
    const keys = Object.keys(found).filter((k) => form.elements[k] && found[k] !== null && found[k] !== '');
    // A connected screen turned up after all: open that section again before filling it.
    if ($('#connected-fields').hidden && keys.some((k) => $('#connected-fields').contains(form.elements[k]))) setConnectedSkipped(false);
    for (const k of keys) { setSkipped(form.elements[k], false); form.elements[k].value = found[k]; }
    if (!keys.length) {
      status.textContent = "Couldn't find a twin card in that. Type it in below.";
      return;
    }
    status.classList.add('ok');
    track('screenshots_read');
    status.textContent = `Got ${keys.length} detail${keys.length === 1 ? '' : 's'}. Check them, then continue. Anything your card didn't show can stay empty.`;
  }

  // ---------- shareable card (1080x1920, drawn on canvas) ----------
  const C = { ink: '#0b0c0a', lime: '#d4f57a', coral: '#ff7f6a', peri: '#9ba8ff', teal: '#3fd0c0', moss: '#4f7d2c' };
  const DISPLAY = 'Unbounded, "Arial Black", sans-serif';
  const BODY = '"DM Sans", system-ui, sans-serif';

  function glowBlob(ctx, x, y, rx, ry, color, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function glowRing(ctx, x, y, r, core) {
    const pass = (color, blur, width) => {
      ctx.save();
      ctx.shadowColor = color; ctx.shadowBlur = blur;
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    };
    pass(C.coral, 90, 30);
    pass(C.coral, 40, 22);
    pass(C.peri, 26, 14);
    pass(core, 8, 7);
  }

  function fitFont(ctx, text, weight, size, family, maxWidth) {
    do { ctx.font = `${weight} ${size}px ${family}`; size -= 2; } while (ctx.measureText(text).width > maxWidth && size > 20);
  }

  // Centered, wrapped text where some runs are bold. parts: [[text, bold, redact], ...]. Returns next y.
  // A redacted run is drawn as a solid bar the width of its text: deliberately hidden, not missing.
  function richText(ctx, parts, cx, y, maxWidth, size, color) {
    const font = (bold) => `${bold ? 700 : 400} ${size}px ${BODY}`;
    const words = [];
    for (const [t, bold, redact] of parts) {
      for (const w of String(t).split(/(\s+)/)) if (w) words.push({ w: /^\s+$/.test(w) ? ' ' : w, bold, redact });
    }
    const lines = [[]];
    let width = 0;
    for (const word of words) {
      ctx.font = font(word.bold);
      word.width = ctx.measureText(word.w).width;
      if (width + word.width > maxWidth && word.w !== ' ' && lines.at(-1).length) { lines.push([]); width = 0; }
      if (word.w === ' ' && !lines.at(-1).length) continue;
      lines.at(-1).push(word);
      width += word.width;
    }
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const line of lines) {
      while (line.length && line.at(-1).w === ' ') line.pop();
      let x = cx - line.reduce((n, w) => n + w.width, 0) / 2;
      for (const word of line) {
        ctx.font = font(word.bold);
        if (word.redact) {
          ctx.save();
          ctx.fillStyle = C.coral;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(x, y - size * 0.82, word.width, size * 1.02, size * 0.26);
          else ctx.rect(x, y - size * 0.82, word.width, size * 1.02);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillText(word.w, x, y);
        }
        x += word.width;
      }
      y += size * 1.38;
    }
    return y;
  }

  async function drawCard(d, found) {
    try {
      await Promise.all(['800 60px Unbounded', '700 46px "DM Sans"', '400 46px "DM Sans"'].map((f) => document.fonts.load(f)));
    } catch { /* fall back to system fonts */ }

    const W = 1080, H = 1920, cx = W / 2;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = C.ink;
    ctx.fillRect(0, 0, W, H);
    glowBlob(ctx, cx, -40, 900, 330, C.moss, 0.95);
    glowBlob(ctx, -80, 1050, 330, 520, C.coral, 0.28);
    glowBlob(ctx, W + 80, 760, 330, 520, C.peri, 0.3);
    glowBlob(ctx, cx, 1560, 1000, 240, C.moss, 0.7);

    // Our horizon: a giant record rising from the bottom edge.
    const ry = found ? 2710 : 2560, rr = 900;
    const grooves = [C.peri, C.coral, C.teal, C.lime, C.peri, C.coral, C.teal];
    ctx.fillStyle = C.ink;
    ctx.beginPath(); ctx.arc(cx, ry, rr, 0, Math.PI * 2); ctx.fill();
    grooves.forEach((color, i) => {
      ctx.save();
      ctx.shadowColor = color; ctx.shadowBlur = i === 0 ? 70 : 28;
      ctx.strokeStyle = color; ctx.lineWidth = i === 0 ? 20 : 9;
      ctx.globalAlpha = i === 0 ? 1 : 0.85 - i * 0.08;
      ctx.beginPath(); ctx.arc(cx, ry, rr - i * 44, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    });

    // Header
    ctx.textAlign = 'center';
    ctx.fillStyle = C.coral;
    ctx.font = `700 34px ${BODY}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '5px';
    ctx.fillText(found ? 'FOUND MY AUDIO TWIN' : 'LOOKING FOR MY AUDIO TWIN', cx, 250);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.fillStyle = C.lime;
    const anyConnected = !!((d.bridge_artist_a && d.bridge_artist_b) || d.connected_song || d.shared_genre
      || Number.isInteger(d.shared_artist_count) || Number.isInteger(d.shared_listening_age_decade));
    const heading = found ? 'Found them.' : anyConnected ? "How we're connected" : 'Are you my twin?';
    fitFont(ctx, heading, 800, 74, DISPLAY, 940);
    ctx.fillText(heading, cx, 350);

    // Two overlapping rings: me, and whoever you are.
    const y = found ? 640 : 760, r = found ? 180 : 215, x1 = cx - (found ? 126 : 150), x2 = cx + (found ? 126 : 150);
    glowRing(ctx, x1, y, r, C.lime);
    glowRing(ctx, x2, y, r, '#eef0ff');
    ctx.fillStyle = '#161713';
    ctx.beginPath(); ctx.arc(x1, y, r - 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x2, y, r - 4, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(x1, y, r - 4, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = C.coral;
    ctx.beginPath(); ctx.arc(x2, y, r - 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = C.ink; ctx.lineWidth = 16; ctx.lineCap = 'round';
    for (const [dx, h] of found ? [[-30, 36], [0, 100], [30, 36]] : [[-36, 44], [0, 120], [36, 44]]) {
      ctx.beginPath(); ctx.moveTo(cx + dx, y - h / 2); ctx.lineTo(cx + dx, y + h / 2); ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${found ? 100 : 120}px ${DISPLAY}`;
    ctx.fillStyle = C.lime;
    ctx.fillText(initials(d.display_name), x1 - (found ? 68 : 82), y + 6);
    ctx.fillStyle = C.peri;
    ctx.fillText(found ? initials(found.display_name) : '?', x2 + (found ? 68 : 82), y + 6);
    ctx.textBaseline = 'alphabetic';

    if (found) {
      // What we have in common, as big values with small labels. No sentences.
      const label = (text, yy) => {
        ctx.fillStyle = C.coral;
        ctx.font = `700 26px ${BODY}`;
        if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
        ctx.fillText(text.toUpperCase(), cx, yy);
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      };
      const big = (text, yy, size, color = C.lime, width = 940) => {
        ctx.fillStyle = color;
        fitFont(ctx, text, 800, size, DISPLAY, width);
        ctx.fillText(text, cx, yy);
      };
      const hasBridge = !!(d.bridge_artist_a && d.bridge_artist_b);
      const tiles = [];
      if (Number.isInteger(d.shared_artist_count)) tiles.push([String(d.shared_artist_count), 'top artists shared']);
      if (Number.isInteger(d.connected_song_plays) && d.connected_song) tiles.push([String(d.connected_song_plays), 'plays each']);
      if (d.shared_genre) tiles.push([d.shared_genre, 'shared top genre']);
      if (Number.isInteger(d.shared_listening_age_decade)) tiles.push([`${d.shared_listening_age_decade}s`, 'listening age']);
      const nothing = !hasBridge && !d.connected_song && !tiles.length;
      // Center the block between the rings and the footer.
      const height = (hasBridge ? 215 : 0) + (d.connected_song ? 150 : 0) + (tiles.length ? 175 : 0) + (nothing ? 150 : 0) + 90;
      let ty = 900 + Math.max(0, (650 - height) / 2);
      if (hasBridge) {
        label('Our bridge artists', ty + 30);
        big(d.bridge_artist_a, ty + 95, 58);
        big(d.bridge_artist_b, ty + 165, 58, C.peri);
        ty += 215;
      }
      if (d.connected_song) {
        label('Both had on repeat', ty + 30);
        big(d.connected_song, ty + 95, 54, '#ffffff');
        ty += 150;
      }
      if (tiles.length) {
        const w = 940 / tiles.length;
        tiles.forEach(([value, text], i) => {
          const tx = cx - 470 + w * (i + 0.5);
          ctx.fillStyle = C.lime;
          fitFont(ctx, value, 800, 68, DISPLAY, w - 36);
          ctx.fillText(value, tx, ty + 85);
          ctx.fillStyle = 'rgba(241,242,234,.75)';
          ctx.font = `400 26px ${BODY}`;
          ctx.fillText(text, tx, ty + 128);
        });
        ty += 175;
      }
      if (nothing) {
        label('Verified twins', ty + 30);
        big('Same ears, different person.', ty + 95, 50);
        ty += 150;
      }
      big(`${found.confidence}% match`, ty + 70, 54, C.coral);
    } else {
      // The card, in words. Built from whatever this person's cards actually showed.
      // Numbers are drawn as bars: they are the part only a real twin knows.
      let ty = 1120;
      const hasBridge = !!(d.bridge_artist_a && d.bridge_artist_b);
      const hasCount = Number.isInteger(d.shared_artist_count);
      const hasPlays = Number.isInteger(d.connected_song_plays);
      // While looking, the numbers are drawn as bars (only a real twin knows them). Once the twin
      // is found there is nothing left to prove, so the card shows them off.
      const num = (n) => (found ? [String(n), true] : ['000', true, true]);
      if (hasBridge) ty = richText(ctx, [['We both go from '], [d.bridge_artist_a, true], [' to '], [d.bridge_artist_b, true], [" like it's nothing."]], cx, ty, 900, 46, C.lime) + 28;
      const line2 = [];
      if (hasCount) line2.push(num(d.shared_artist_count), [' of our top artists are the same. ']);
      if (d.shared_genre) line2.push(['We share '], [d.shared_genre, true], [' as a top genre. ']);
      if (Number.isInteger(d.shared_listening_age_decade)) line2.push(['Our listening ages are both in the '], [`${d.shared_listening_age_decade}s`, true], ['. ']);
      if (d.connected_song) {
        line2.push(['We each played '], [d.connected_song, true]);
        if (hasPlays) line2.push([' '], num(d.connected_song_plays), [' times.']);
        else line2.push([' on repeat.']);
      }
      if (line2.length) ty = richText(ctx, line2, cx, ty, 900, 46, C.lime) + 28;
      if (!found && d.twin_city) ty = richText(ctx, [['You are somewhere near '], [d.twin_city, true], ['.']], cx, ty, 900, 46, C.lime) + 28;
      if (!found && !anyConnected && (Number.isInteger(d.twin_age) || d.twin_sign)) {
        ty = richText(ctx, [['My card says your age is '], ['000', true, true], [' and your star sign is '], ['000000', true, true], ['.']], cx, ty, 900, 46, C.lime) + 28;
      }
      const hidden = (hasCount ? 1 : 0) + (hasPlays ? 1 : 0);
      const tease = hidden === 2 ? 'Only my real twin knows the two hidden numbers.' : hidden === 1 ? 'Only my real twin knows the hidden number.' : 'Only my real twin can prove it.';
      if (!found) ty = richText(ctx, [[tease]], cx, ty - 4, 900, 38, C.peri) + 36;
      if (!found) richText(ctx, [[hasBridge || d.connected_song ? 'Got this card? Prove it at' : 'Is this you? Prove it at'], [' ' + location.host.replace(/^www\./, ''), true]], cx, ty, 900, 46, '#ffffff');

    }

    // Footer
    ctx.textAlign = 'center';
    ctx.fillStyle = C.lime;
    const host = location.host.replace(/^www\./, '').toUpperCase();
    if (found) {
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 30px ${BODY}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
      ctx.fillText('FIND YOURS AT', cx, 1630);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      ctx.fillStyle = C.lime;
    }
    fitFont(ctx, host, 800, found ? 58 : 50, DISPLAY, 860);
    ctx.fillText(host, cx, found ? 1700 : 1800);
    ctx.fillStyle = 'rgba(241,242,234,.6)';
    ctx.font = `400 26px ${BODY}`;
    ctx.fillText('Unofficial. Not affiliated with Spotify.', cx, found ? 1752 : 1856);

    // Film grain
    const tile = document.createElement('canvas');
    tile.width = tile.height = 256;
    const tctx = tile.getContext('2d');
    const img = tctx.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 46;
    }
    tctx.putImageData(img, 0, 0);
    ctx.fillStyle = ctx.createPattern(tile, 'repeat');
    ctx.fillRect(0, 0, W, H);

    return canvas;
  }

  const foundText = () => `I found my audio twin. Find yours: ${location.origin}`;
  const shareText = () => (saved?.data?.bridge_artist_a && saved?.data?.bridge_artist_b
    ? `Looking for my audio twin. If you got this same "How we're connected" card, prove it here: ${location.origin}`
    : `Looking for my audio twin. If this sounds like you, prove it here: ${location.origin}`);
  const toFile = (canvas) => new Promise((resolve) =>
    canvas.toBlob((blob) => resolve(new File([blob], 'my-audio-twin.png', { type: 'image/png' })), 'image/png'));

  async function saveCard(canvas) {
    track('card_saved');
    const url = URL.createObjectURL(await toFile(canvas));
    const a = document.createElement('a');
    a.href = url; a.download = 'my-audio-twin.png';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function shareCard(canvas, btn, found) {
    const caption = found ? foundText() : shareText();
    const file = await toFile(canvas);
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: caption });
        track(found ? 'found_card_shared' : 'card_shared');
        return;
      }
    } catch (err) {
      if (err.name === 'AbortError') return; // they closed the share sheet
    }
    // No file sharing here (most desktops): save the image and copy the caption.
    await saveCard(canvas);
    try { await navigator.clipboard.writeText(caption); btn.textContent = 'Saved. Caption copied'; }
    catch { btn.textContent = 'Saved'; }
  }

  async function posterSection(found) {
    const wrap = el('div', 'step-body');
    const canvas = await drawCard(saved.data, found);
    canvas.className = 'poster';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', found ? 'Share card: I found my audio twin' : saved.data.bridge_artist_a && saved.data.bridge_artist_b
      ? `Share card: bridge artists ${saved.data.bridge_artist_a} and ${saved.data.bridge_artist_b}`
      : 'Share card: looking for my audio twin');
    const row = el('div', 'row mid');
    const shareBtn = button(found ? 'Share that I found them' : 'Share my card', 'cta', () => shareCard(canvas, shareBtn, found));
    row.append(shareBtn, button('Save image', 'ghost', () => saveCard(canvas)));
    wrap.append(canvas, row);
    return wrap;
  }

  // ---------- results ----------
  function matchCard(m) {
    const card = el('div', 'card hit');
    const who = el('div', 'who');
    const text = el('div');
    text.append(el('div', 'name', m.display_name), el('div', 'verdict', m.confidence >= 95 ? `It's them. ${m.confidence}% match` : `Looks like them. ${m.confidence}% match`));
    who.append(halo(initials(m.display_name), 'avatar'), text);
    card.append(who);
    card.append(el('p', m.describes_you ? 'hint ok' : 'hint warn', m.describes_you
      ? 'Their twin card describes you.'
      : "They matched your card, but haven't shown a twin card that describes you. Be a little careful before sharing your contact."));

    if (m.contact) {
      const c = el('div', 'contact');
      c.append(el('small', '', 'Say hi'), el('b', '', m.contact));
      card.append(c);
    } else if (m.you_shared) {
      card.append(el('p', 'hint', `You've shared your contact. Waiting on ${m.display_name} to do the same. Check back soon.`));
    } else {
      const note = m.they_shared
        ? `${m.display_name} has already shared theirs. Share yours to see it.`
        : 'Neither of you sees the other\'s contact until you both tap share.';
      const btn = button(`Share my contact with ${m.display_name}`, 'cta', async () => {
        btn.disabled = true;
        try { await api('POST', `/api/profiles/${saved.id}/share`, { ref: m.ref }); track('contact_shared'); await loadMatches(); }
        catch (err) { showError(err.message); btn.disabled = false; }
      });
      card.append(el('p', 'hint', note), btn);
    }
    return card;
  }

  function actions() {
    const row = el('div', 'row');
    row.append(
      button('Check again', 'ghost', loadMatches),
      button('Edit my card', 'ghost', () => { fillForm(saved.data); show('cards'); }),
      button('Delete my card', 'ghost danger', removeProfile),
    );
    return row;
  }

  async function loadMatches() {
    showError('');
    results.replaceChildren();
    const pulse = el('div', 'pulse');
    pulse.append(el('i'), el('i'), el('i'), el('i'));
    results.append(pulse, el('h2', '', 'Listening for them…'));

    let matches, unverified;
    try {
      ({ matches, unverified } = await api('GET', `/api/profiles/${saved.id}/matches`));
    } catch (err) {
      if (err.status === 401) { saved = null; persist(); fillForm(null); show('intro'); return; }
      results.replaceChildren(el('h2', 'coral', 'Lost the signal.'), el('p', 'lede', err.message), button('Try again', 'cta', loadMatches));
      return;
    }

    results.replaceChildren();
    track(matches.length ? 'twin_found' : 'twin_not_yet');
    if (matches.length) {
      results.append(
        el('h2', '', 'Found them.'),
        el('p', 'lede', 'Somewhere out there, someone has your exact ears. Turns out they were looking too.'),
        ...matches.map(matchCard),
        el('p', 'section-label', 'Tell everyone'),
        el('p', 'hint', 'Post this card. It shows your initials only, never a name or contact.'),
        await posterSection(matches[0]),
      );
    } else {
      results.append(
        el('h2', 'coral', 'Not yet.'),
        el('p', 'lede', "Your twin hasn't signed up yet. Check back later to see if they've been found."),
        ...(saved.data.twin_age === null || !saved.data.twin_sign
          ? [el('p', 'hint warn', "We can only confirm a twin when both of you add the age and star sign from your My Audio Twin card. Tap 'Edit my card' below to add yours.")]
          : []),
        el('p', 'callout', 'You are saved on this device. Open myaudiotwin.app again any time and this page will show your twin the moment they join.'),
        el('p', 'section-label', 'Help them find you'),
        el('p', 'hint', 'Post this card. When your twin sees it, they can prove it here.'),
        await posterSection(),
      );
    }
    if (unverified) {
      results.append(el('p', 'hint warn', "Someone entered a card close to yours, but some details don't line up. Double-check yours against your screenshot."));
    }
    results.append(
      el('p', 'hint', 'Your real twin only ever shows up on this page. Anyone who just DMs you is unverified.'),
      actions(),
    );
  }

  async function removeProfile() {
    if (!confirm('Delete your card? Your twin will no longer be able to find you.')) return;
    try {
      await api('DELETE', `/api/profiles/${saved.id}`);
    } catch (err) {
      if (err.status !== 401) { showError(err.message); return; }
    }
    saved = null;
    persist();
    fillForm(null);
    show('intro');
  }

  // ---------- wiring ----------
  progress.replaceChildren(...FORM_STEPS.map(() => el('span')));
  $('#shots').addEventListener('change', async (e) => {
    const files = [...e.target.files].slice(0, 4);
    if (files.length) await readShots(files, $('#shots-status'));
    e.target.value = '';
  });
  setUpSkips();
  form.addEventListener('input', () => { if (!errorBox.hidden) showError(''); });
  $('#start').addEventListener('click', () => { track('start'); show('cards'); });
  loadTicker();
  $('#back').addEventListener('click', () => show(ORDER[ORDER.indexOf(current) - 1]));
  form.addEventListener('submit', (e) => {
    e.preventDefault(); // Enter key and the round button both land here
    if (!FORM_STEPS.includes(current) || !validStep(current)) return;
    if (current === 'you') submit();
    else show(ORDER[ORDER.indexOf(current) + 1]);
  });

  if (saved?.id && saved.token && saved.data) {
    fillForm(saved.data);
    show('results');
    loadMatches();
  } else {
    saved = null;
    show('intro');
  }
})();
