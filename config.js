/* Общие настройки виджетов.
 * Итоговое значение = по умолчанию ← параметры URL ← сохранённое на странице /settings.
 * Виджеты опрашивают /api/settings и применяют изменения на лету.
 */
window.WidgetConfig = (() => {
  // t: num | bool | text | select | accent;  g: группа на странице настроек
  const SCHEMA = {
    chat: [
      { k: "channel", t: "text", d: "", label: "Канал Twitch", g: "Канал", ph: "имя_канала" },
      { k: "history", t: "num", d: 15, min: 0, max: 50, step: 1, label: "Сообщений из истории при запуске", g: "Канал", note: "применяется при перезапуске/смене канала" },
      { k: "fontsize", t: "num", d: 26, min: 12, max: 60, step: 1, label: "Размер текста", unit: "px", g: "Текст" },
      { k: "width", t: "num", d: 520, min: 200, max: 1200, step: 10, label: "Ширина колонки", unit: "px", g: "Текст" },
      { k: "gap", t: "num", d: 12, min: 0, max: 40, step: 1, label: "Отступ между сообщениями", unit: "px", g: "Текст" },
      { k: "max", t: "num", d: 40, min: 3, max: 100, step: 1, label: "Сообщений на экране", g: "Текст" },
      { k: "fade", t: "bool", d: true, label: "Растворять старые сообщения сверху", g: "Текст" },
      { k: "nickstyle", t: "select", d: "color", opts: [["color", "Цветной"], ["outline", "Белый с обводкой"]], label: "Ник", g: "Ники" },
      { k: "stroke", t: "num", d: 0.5, min: 0, max: 3, step: 0.1, label: "Толщина обводки", unit: "px", g: "Ники", when: (v) => v.nickstyle === "outline" },
      { k: "badges", t: "bool", d: true, label: "Значки (бейджи)", g: "Ники" },
      { k: "emotes", t: "bool", d: true, label: "Эмоуты", g: "Ники" },
      { k: "subs", t: "bool", d: false, label: "Подписки и рейды строкой", g: "Ники" },
      { k: "roty", t: "num", d: -22, min: -60, max: 60, step: 1, label: "Поворот влево/вправо", unit: "°", g: "Перспектива", note: "минус — левый край вглубь, плюс — правый, 0 — без наклона" },
      { k: "rotx", t: "num", d: 4, min: -30, max: 30, step: 1, label: "Наклон вверх/вниз", unit: "°", g: "Перспектива" },
      { k: "persp", t: "num", d: 800, min: 200, max: 3000, step: 50, label: "Глубина (меньше — сильнее)", unit: "px", g: "Перспектива" },
      { k: "vpx", t: "num", d: 50, min: 0, max: 100, step: 1, label: "Точка схода по X", unit: "%", g: "Перспектива" },
      { k: "vpy", t: "num", d: 40, min: 0, max: 100, step: 1, label: "Точка схода по Y", unit: "%", g: "Перспектива" },
    ],
    music: [
      { k: "theme", t: "select", d: "glass", opts: [["glass", "Стекло (размытая обложка)"], ["dark", "Тёмная"], ["light", "Светлая"], ["minimal", "Без подложки"]], label: "Тема", g: "Вид" },
      { k: "layout", t: "select", d: "card", opts: [["card", "Карточка"], ["compact", "Компактный"]], label: "Размер", g: "Вид" },
      { k: "align", t: "select", d: "left", opts: [["left", "Обложка слева"], ["right", "Обложка справа"]], label: "Расположение", g: "Вид" },
      { k: "scale", t: "num", d: 1, min: 0.4, max: 2.5, step: 0.05, label: "Масштаб", unit: "×", g: "Вид" },
      { k: "width", t: "num", d: 560, min: 280, max: 1000, step: 10, label: "Ширина", unit: "px", g: "Вид" },
      { k: "radius", t: "num", d: 22, min: 0, max: 50, step: 1, label: "Скругление", unit: "px", g: "Вид" },
      { k: "accent", t: "accent", d: "auto", label: "Акцентный цвет", g: "Вид" },
      { k: "showLabel", t: "bool", d: true, label: "Подпись над названием", g: "Тексты" },
      { k: "label", t: "text", d: "Сейчас играет", label: "Текст при воспроизведении", g: "Тексты", when: (v) => v.showLabel },
      { k: "pausedLabel", t: "text", d: "На паузе", label: "Текст на паузе", g: "Тексты", when: (v) => v.showLabel },
      { k: "progress", t: "bool", d: true, label: "Полоса прогресса", g: "Тексты" },
      { k: "autohide", t: "num", d: 5, min: 0, max: 60, step: 1, label: "Скрывать после паузы через", unit: "с", g: "Поведение", note: "0 — не скрывать" },
      { k: "anim", t: "bool", d: true, label: "Анимации", g: "Поведение" },
      { k: "tilt", t: "bool", d: false, label: "Перспектива", g: "Перспектива" },
      { k: "roty", t: "num", d: 22, min: -60, max: 60, step: 1, label: "Поворот влево/вправо", unit: "°", g: "Перспектива", note: "плюс — правый край вглубь, минус — левый", when: (v) => v.tilt },
      { k: "rotx", t: "num", d: -4, min: -30, max: 30, step: 1, label: "Наклон вверх/вниз", unit: "°", g: "Перспектива", when: (v) => v.tilt },
      { k: "persp", t: "num", d: 900, min: 200, max: 3000, step: 50, label: "Глубина (меньше — сильнее)", unit: "px", g: "Перспектива", when: (v) => v.tilt },
    ],
  };

  const PROFILES = {
    chat: { kind: "chat", title: "Чат", url: "/chat.html", size: [450, 600] },
    music: { kind: "music", title: "Плеер — плоский", url: "/", size: [660, 210] },
    "music-corner": { kind: "music", title: "Плеер — угол с перспективой", url: "/corner", size: [700, 260],
      defaults: { align: "right", tilt: true, roty: 22, rotx: -4 } },
  };

  function profileFor(kind) {
    const q = new URLSearchParams(location.search);
    if (q.get("profile") && PROFILES[q.get("profile")]) return q.get("profile");
    if (kind === "music" && /\/corner\/?$/.test(location.pathname)) return "music-corner";
    return kind;
  }

  function defaults(profile) {
    const p = PROFILES[profile];
    const out = {};
    for (const f of SCHEMA[p.kind]) out[f.k] = f.d;
    return Object.assign(out, p.defaults || {});
  }

  // старые/короткие параметры URL, чтобы ссылки в OBS продолжали работать
  function fromURL(kind) {
    const q = new URLSearchParams(location.search);
    const out = {};
    for (const f of SCHEMA[kind]) {
      if (!q.has(f.k)) continue;
      const v = q.get(f.k);
      if (f.t === "num") { const n = parseFloat(v); if (Number.isFinite(n)) out[f.k] = n; }
      else if (f.t === "bool") out[f.k] = !(v === "0" || v === "false");
      else out[f.k] = v;
    }
    if (kind === "chat" && q.has("vp")) {
      const [x, y] = q.get("vp").split(",").map(parseFloat);
      if (Number.isFinite(x)) out.vpx = x;
      if (Number.isFinite(y)) out.vpy = y;
    }
    if (kind === "music") {
      if (q.get("label") === "0") { out.showLabel = false; delete out.label; }
      if (q.has("accent")) { const a = q.get("accent").replace("#", ""); out.accent = /^[0-9a-f]{6}$/i.test(a) ? "#" + a : "auto"; }
    }
    return out;
  }

  function clean(kind, values) {
    const out = {};
    for (const f of SCHEMA[kind]) {
      if (!(f.k in values)) continue;
      const v = values[f.k];
      if (f.t === "num" && typeof v === "number" && Number.isFinite(v)) out[f.k] = v;
      else if (f.t === "bool" && typeof v === "boolean") out[f.k] = v;
      else if ((f.t === "text" || f.t === "select" || f.t === "accent") && typeof v === "string") {
        if (f.k === "channel" && !v.trim()) continue; // пустой канал из настроек не перебивает URL
        out[f.k] = v;
      }
    }
    return out;
  }

  async function fetchSaved() {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 1500);
      const r = await fetch("/api/settings", { cache: "no-store", signal: ctl.signal });
      clearTimeout(timer);
      return r.ok ? await r.json() : null;
    } catch (_) { return null; } // открыто как file:// или сервер выключен
  }

  // Вызывает apply(cfg, prev) сразу и при каждом изменении настроек. Промис — после первого apply.
  async function watch(profile, apply) {
    const kind = PROFILES[profile].kind;
    const base = Object.assign(defaults(profile), fromURL(kind));
    let current = null, rev = null, preview = false;
    const set = (cfg) => {
      const key = JSON.stringify(cfg);
      if (current && key === JSON.stringify(current)) return;
      const prev = current; current = cfg;
      apply(Object.assign({}, cfg), prev);
    };
    const merge = (saved) => Object.assign({}, base, clean(kind, (saved && saved.profiles && saved.profiles[profile]) || {}));

    const first = await fetchSaved();
    rev = first ? first.rev : null;
    set(merge(first));

    // мгновенное превью со страницы настроек
    window.addEventListener("message", (e) => {
      const m = e.data;
      if (!m || m.type !== "widget-cfg" || m.profile !== profile) return;
      preview = true;
      set(Object.assign({}, base, clean(kind, m.values || {})));
    });
    if (first) {
      setInterval(async () => {
        if (preview) return;
        const s = await fetchSaved();
        if (s && s.rev !== rev) { rev = s.rev; set(merge(s)); }
      }, 600);
    }
  }

  return { SCHEMA, PROFILES, profileFor, defaults, clean, watch };
})();
