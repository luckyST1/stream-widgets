(() => {
  // Вид настраивается на странице http://127.0.0.1:8765/settings (применяется на лету)
  // или параметрами URL (список и значения по умолчанию — в config.js).
  // Только через URL: demo=1 (демо-трек), poll=1000 (период опроса, мс), profile=music|music-corner.
  // Адрес /corner — вариант с перспективой под верхний правый угол.
  const q = new URLSearchParams(location.search);
  const root = document.documentElement;
  const body = document.body;
  const $ = (id) => document.getElementById(id);
  const w = $("w");
  const pollMs = Math.max(250, parseInt(q.get("poll") || "1000", 10));
  const demoMode = q.get("demo") === "1";

  let cfg = {};
  let lastCoverImg = null, lastPlaying = false;
  const isAutoAccent = () => !/^#[0-9a-f]{6}$/i.test(cfg.accent || "");

  function setAccent(r, g, b) {
    root.style.setProperty("--accent", `rgb(${r}, ${g}, ${b})`);
    root.style.setProperty("--accent-rgb", `${r}, ${g}, ${b}`);
  }

  function applyCfg(c) {
    cfg = c;
    for (const cls of [...body.classList]) if (/^(theme|layout)-/.test(cls)) body.classList.remove(cls);
    body.classList.add("theme-" + cfg.theme, "layout-" + cfg.layout);
    body.classList.toggle("align-right", cfg.align === "right");
    body.classList.toggle("no-progress", !cfg.progress);
    body.classList.toggle("no-anim", !cfg.anim);
    body.classList.toggle("no-label", !cfg.showLabel);
    body.classList.toggle("tilted", !!cfg.tilt);
    root.style.setProperty("--scale", cfg.scale);
    root.style.setProperty("--width", cfg.width + "px");
    root.style.setProperty("--radius", cfg.radius + "px");
    root.style.setProperty("--roty", cfg.roty + "deg");
    root.style.setProperty("--rotx", cfg.rotx + "deg");
    root.style.setProperty("--persp", cfg.persp + "px");
    // поворот вокруг ближнего к зрителю края
    $("tilt").style.transformOrigin = (cfg.roty > 0 ? "left" : "right") + " " + (cfg.rotx < 0 ? "top" : "bottom");
    if (!isAutoAccent()) {
      const n = parseInt(cfg.accent.slice(1), 16);
      setAccent(n >> 16, (n >> 8) & 255, n & 255);
    } else if (lastCoverImg) extractAccent(lastCoverImg);
    $("label").textContent = lastPlaying ? cfg.label : cfg.pausedLabel;
  }

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Яркий доминирующий цвет обложки -> акцент (полоска, эквалайзер, свечение)
  function extractAccent(img) {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 32;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 32, 32);
      const d = ctx.getImageData(0, 0, 32, 32).data;
      const buckets = new Map();
      let ar = 0, ag = 0, ab = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const sat = max ? (max - min) / max : 0, val = max / 255;
        ar += r; ag += g; ab += b; n++;
        if (val < 0.25 || sat < 0.25) continue;
        const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
        const e = buckets.get(key) || { r: 0, g: 0, b: 0, n: 0, s: 0 };
        e.r += r; e.g += g; e.b += b; e.n++; e.s += sat * val;
        buckets.set(key, e);
      }
      let best = null;
      for (const e of buckets.values()) if (!best || e.s > best.s) best = e;
      let r, g, b;
      if (best && best.n >= 3) { r = best.r / best.n; g = best.g / best.n; b = best.b / best.n; }
      else { r = ar / n; g = ag / n; b = ab / n; }
      const k = Math.max(1, 210 / Math.max(r, g, b, 1)); // поднимаем яркость
      setAccent(Math.min(255, r * k) | 0, Math.min(255, g * k) | 0, Math.min(255, b * k) | 0);
    } catch (_) { /* оставляем прежний цвет */ }
  }

  function setTitle(text) {
    const el = $("title");
    el.classList.remove("scroll");
    el.innerHTML = '<span class="m"><span></span></span>';
    const m = el.firstChild;
    m.firstChild.textContent = text;
    requestAnimationFrame(() => {
      if (m.scrollWidth > el.clientWidth + 2) {
        const dup = document.createElement("span");
        dup.textContent = text;
        m.appendChild(dup);
        el.classList.add("scroll");
        el.style.setProperty("--mq-dur", Math.max(7, m.scrollWidth / 2 / 35) + "s");
      }
    });
  }

  let bgFlip = false;
  function setCover(url) {
    const cover = $("cover");
    if (!url) {
      cover.classList.remove("on");
      $("bgA").classList.remove("on");
      $("bgB").classList.remove("on");
      return;
    }
    const img = new Image();
    img.onload = () => {
      cover.src = url;
      cover.classList.add("on");
      const next = bgFlip ? $("bgA") : $("bgB");
      const prev = bgFlip ? $("bgB") : $("bgA");
      bgFlip = !bgFlip;
      next.src = url;
      next.classList.add("on");
      prev.classList.remove("on");
      lastCoverImg = img;
      if (isAutoAccent()) extractAccent(img);
    };
    img.onerror = () => setCover(null);
    img.src = url;
  }

  // ------------------------------------------------------------ состояние
  let trackKey = null, coverUrl = null, visible = false, busy = false;
  let pausedSince = null, failures = 0;
  let sample = { pos: 0, dur: 0, playing: false, t: performance.now() };

  function show(on) {
    if (on === visible) return;
    visible = on;
    w.classList.toggle("hidden", !on);
  }

  async function apply(d) {
    if (!d.active) { show(false); trackKey = null; return; }

    const key = `${d.title}\u0000${d.artist}`;
    if (key !== trackKey && !busy) {
      busy = true;
      const wasVisible = visible && trackKey !== null;
      if (wasVisible) { w.classList.add("changing"); await sleep(320); }
      trackKey = key;
      setTitle(d.title || "Без названия");
      $("artist").textContent = d.artist || "";
      coverUrl = d.cover;
      setCover(coverUrl);
      w.classList.remove("changing");
      busy = false;
    } else if (key === trackKey && d.cover !== coverUrl) {
      coverUrl = d.cover;            // обложка пришла позже названия
      setCover(coverUrl);
    }

    w.classList.toggle("playing", !!d.playing);
    w.classList.toggle("paused", !d.playing);
    lastPlaying = !!d.playing;
    $("label").textContent = d.playing ? cfg.label : cfg.pausedLabel;
    body.classList.toggle("no-duration", !(d.duration > 0));
    sample = { pos: d.position || 0, dur: d.duration || 0, playing: !!d.playing, t: performance.now() };

    if (d.playing) pausedSince = null;
    else if (pausedSince === null) pausedSince = performance.now();
    const hideByPause = cfg.autohide > 0 && pausedSince !== null &&
      performance.now() - pausedSince > cfg.autohide * 1000;
    show(!hideByPause);
  }

  function frame() {
    const { pos, dur, playing, t } = sample;
    if (dur > 0) {
      const cur = Math.min(dur, pos + (playing ? (performance.now() - t) / 1000 : 0));
      $("fill").style.width = (cur / dur * 100).toFixed(3) + "%";
      $("cur").textContent = fmt(cur);
      $("dur").textContent = fmt(dur);
    }
    requestAnimationFrame(frame);
  }

  // демо-трек для превью на странице настроек
  const demoStart = performance.now();
  const demoCover = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#ff5f6d"/><stop offset="1" stop-color="#5b2a86"/></linearGradient></defs>' +
    '<rect width="300" height="300" fill="url(#g)"/><circle cx="210" cy="90" r="90" fill="rgba(255,255,255,.18)"/></svg>');
  const demoData = () => ({
    active: true, title: "Название трека", artist: "Исполнитель", playing: true,
    position: 42 + (performance.now() - demoStart) / 1000, duration: 214, cover: demoCover,
  });

  async function poll() {
    try {
      let data;
      if (demoMode) data = demoData();
      else {
        const r = await fetch("/api/now", { cache: "no-store" });
        if (!r.ok) throw new Error(r.status);
        data = await r.json();
      }
      failures = 0;
      await apply(data);
    } catch (_) {
      if (++failures >= 3) show(false); // сервер выключен — прячем виджет
    }
    setTimeout(poll, pollMs);
  }

  WidgetConfig.watch(WidgetConfig.profileFor("music"), applyCfg).then(() => {
    requestAnimationFrame(frame);
    poll();
  });
})();
