/* Twitch-чат для OBS (Browser Source). Подключается к Twitch IRC напрямую.
 *
 * Вид настраивается на странице http://127.0.0.1:8765/settings (применяется на лету)
 * или параметрами URL — список и значения по умолчанию в config.js.
 * Только через URL:
 *   oauth=oauth:xxx / nick=NAME — авторизация (необязательно; без неё чтение анонимно)
 *   demo=1   — демо-сообщения без подключения
 *   debug=1  — статус соединения в углу
 *   profile=chat — какой набор сохранённых настроек использовать
 */
(() => {
  const q = new URLSearchParams(location.search);
  const $ = (s) => document.querySelector(s);
  const chatEl = $("#chat");
  const dbgEl = $("#dbg");
  const body = document.body;

  // постоянные параметры (только из URL); остальное приходит из WidgetConfig
  const cfg = {
    nick: (q.get("nick") || "").trim(),
    oauth: (q.get("oauth") || "").trim(),
    demo: q.get("demo") === "1",
    debug: q.get("debug") === "1",
  };

  function applyCfg(c, prev) {
    Object.assign(cfg, c);
    cfg.channel = String(cfg.channel || "").trim().toLowerCase().replace(/^#/, "");
    cfg.max = Math.max(3, cfg.max | 0);
    cfg.history = Math.max(0, cfg.history | 0);
    const root = document.documentElement.style;
    root.setProperty("--width", cfg.width + "px");
    root.setProperty("--fs", cfg.fontsize + "px");
    root.setProperty("--gap", cfg.gap + "px");
    root.setProperty("--persp", cfg.persp + "px");
    root.setProperty("--roty", cfg.roty + "deg");
    root.setProperty("--rotx", cfg.rotx + "deg");
    root.setProperty("--vp", `${cfg.vpx}% ${cfg.vpy}%`);
    root.setProperty("--stroke", cfg.stroke + "px");
    // поворачиваем вокруг края, который остаётся ближе к зрителю — так текст не вылезает за источник
    chatEl.style.transformOrigin = (cfg.roty < 0 ? "right" : "left") + " " + (cfg.rotx < 0 ? "top" : "bottom");
    chatEl.classList.toggle("fade", !!cfg.fade);
    chatEl.classList.toggle("nopersp", cfg.roty === 0 && cfg.rotx === 0);
    body.classList.toggle("nick-outline", cfg.nickstyle === "outline");
    body.classList.toggle("no-badges", !cfg.badges);
    dbgEl.classList.toggle("on", cfg.debug);
    while (chatEl.children.length > cfg.max) chatEl.removeChild(chatEl.firstChild);
    if (prev && prev.channel !== cfg.channel && started && !cfg.demo) switchChannel();
  }

  const dbg = (() => {
    let lines = [];
    return (s) => {
      if (!cfg.debug) return;
      lines.push(s); if (lines.length > 6) lines.shift();
      dbgEl.textContent = lines.join("\n");
    };
  })();

  // ---------------------------------------------------------------- бейджи
  // Карты "set/version" -> url картинки. Глобальные сразу, канала — по room-id.
  const badgeMaps = { global: new Map(), channel: new Map() };
  let channelBadgesFor = null;

  async function loadBadgeSet(url, into) {
    try {
      const r = await fetch(url);
      const data = await r.json();
      for (const set of data || []) {
        for (const v of set.versions || []) {
          into.set(set.set_id + "/" + v.id, v.image_url_2x || v.image_url_4x || v.image_url_1x);
        }
      }
    } catch (e) { dbg("badges err " + url.split("/").pop()); }
  }
  function badgeUrl(pair) {
    return badgeMaps.channel.get(pair) || badgeMaps.global.get(pair) || null;
  }
  // промис, чтобы история чата отрисовалась уже со значками
  let badgesReady = Promise.resolve();
  const globalBadges = loadBadgeSet("https://api.ivr.fi/v2/twitch/badges/global", badgeMaps.global);
  function loadChannelBadges() {
    badgeMaps.channel.clear();
    channelBadgesFor = null;
    badgesReady = Promise.all([
      globalBadges,
      cfg.channel ? loadBadgeSet("https://api.ivr.fi/v2/twitch/badges/channel?login=" + encodeURIComponent(cfg.channel), badgeMaps.channel) : null,
    ]);
  }

  // ---------------------------------------------------------------- цвета
  const TWITCH_COLORS = ["#ff4a4a", "#ff7a1a", "#e8a412", "#3ddc5a", "#00b5ad", "#1e9ff5",
    "#8a5cf6", "#c85cf6", "#ff5cb8", "#5c8a3d"];
  function nickColor(tagColor, name) {
    let c = tagColor && /^#[0-9a-f]{6}$/i.test(tagColor) ? tagColor : null;
    if (!c) {
      let h = 0;
      for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
      c = TWITCH_COLORS[Math.abs(h) % TWITCH_COLORS.length];
    }
    return readable(c);
  }
  // слишком тёмные цвета (синий, тёмно-красный…) подсвечиваем, чтобы ник читался на стриме, как делает сам Twitch
  function readable(hex) {
    let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    if (lum >= 0.45) return hex;
    const k = Math.min(0.6, (0.45 - lum) * 1.4);
    [r, g, b] = [r, g, b].map((v) => Math.round(v + (255 - v) * k));
    return `rgb(${r}, ${g}, ${b})`;
  }

  // ---------------------------------------------------------------- эмоуты
  // Тег emotes: id:start-end,id2:start-end/… Позиции — в код-поинтах строки.
  function parseEmotes(tag, text) {
    if (!tag || !cfg.emotes) return [];
    const chars = [...text]; // код-поинты
    const out = [];
    for (const item of tag.split("/")) {
      const [id, ranges] = item.split(":");
      if (!id || !ranges) continue;
      for (const r of ranges.split(",")) {
        const [a, b] = r.split("-").map(Number);
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        // основной вариант — код-поинты; запасной — UTF-16 индексы
        let slice = chars.slice(a, b + 1).join("");
        if (!slice || /\s/.test(slice)) {
          const alt = text.slice(a, b + 1);
          if (alt && !/\s/.test(alt) && alt.length <= 40) slice = alt;
        }
        if (slice && slice.length <= 40) out.push({ start: a, end: b, id });
      }
    }
    return out.sort((x, y) => x.start - y.start);
  }

  function appendTextWithEmotes(container, text, emoteTag) {
    const chars = [...text];
    const emotes = parseEmotes(emoteTag, text);
    let i = 0; // индекс в код-поинтах
    const pushText = (s) => { if (s) container.appendChild(document.createTextNode(s)); };
    for (const e of emotes) {
      if (e.start < i) continue;
      pushText(chars.slice(i, e.start).join(""));
      const img = document.createElement("img");
      img.className = "emote";
      img.alt = chars.slice(e.start, e.end + 1).join("");
      img.title = img.alt;
      img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${e.id}/default/dark/2.0`;
      img.onerror = () => { img.replaceWith(document.createTextNode(img.alt)); };
      container.appendChild(img);
      i = e.end + 1;
    }
    pushText(chars.slice(i).join(""));
  }

  // ---------------------------------------------------------------- рендер
  const BUBBLE = "💬";
  function el(cls, tag = "div") { const e = document.createElement(tag); e.className = cls; return e; }

  function buildBadges(tagBadges) {
    const span = el("badges", "span");
    if (!tagBadges) return span;
    for (const pair of tagBadges.split(",")) {
      const url = badgeUrl(pair.trim());
      if (!url) continue;
      const img = document.createElement("img");
      img.className = "badge";
      img.src = url;
      img.alt = "";
      img.onerror = () => img.remove();
      span.appendChild(img);
    }
    return span;
  }

  function addMessage(tags, text) {
    const name = tags["display-name"] || tags.login || "anon";
    const color = nickColor(tags.color, name);
    const msg = el("msg");
    if (tags.id) msg.dataset.mid = tags.id;
    if (tags["user-id"]) msg.dataset.uid = tags["user-id"];
    msg.style.setProperty("--nc", color);
    if (tags["msg-id"] === "highlighted-message") msg.classList.add("hl");

    // «в ответ @…»
    if (tags["reply-parent-display-name"]) {
      const r = el("reply");
      const icon = el("ricon", "i"); icon.textContent = BUBBLE;
      const who = document.createElement("span");
      const b = document.createElement("b"); b.textContent = "@" + tags["reply-parent-display-name"];
      who.append(document.createTextNode("replying to "), b, document.createTextNode(":"));
      const rt = el("rtext", "span"); rt.textContent = tags["reply-parent-msg-body"] || "";
      r.append(icon, who, rt);
      msg.appendChild(r);
    }

    const body = el("body");
    let t = text;
    if (t.startsWith("ACTION ")) { t = t.slice(8).replace(/$/, ""); msg.classList.add("action"); }

    body.appendChild(buildBadges(tags.badges));
    const nick = el("nick", "span");
    nick.textContent = name;
    nick.setAttribute("data-nick", name);
    const sep = el("sep", "span"); sep.textContent = ": ";
    body.append(nick, sep);
    const txt = el("text", "span");
    appendTextWithEmotes(txt, t, tags.emotes);
    body.appendChild(txt);
    msg.appendChild(body);

    chatEl.appendChild(msg);
    while (chatEl.children.length > cfg.max) chatEl.removeChild(chatEl.firstChild);
  }

  // подписки/рейды — только при ?subs=1, компактной строкой
  const SUB_LABELS = {
    sub: "подписался", resub: "переподписка", subgift: "подарил(а) подписку",
    submysterygift: "дарит подписки", giftpaidupgrade: "продлил(а) подарок",
    raid: "рейд", announcement: "объявление",
  };
  const TIER = { 1000: "Tier 1", 2000: "Tier 2", 3000: "Tier 3", Prime: "Prime" };
  function addNotice(tags) {
    if (!cfg.subs) return;
    const id = tags["msg-id"];
    if (!SUB_LABELS[id]) return;
    const name = tags["display-name"] || "???";
    const line = el("subline msg");
    const nick = el("nick", "span");
    nick.textContent = name;
    line.appendChild(nick);
    let extra = "";
    if (id === "sub" || id === "resub") extra = " — " + (TIER[tags["msg-param-sub-plan"]] || "");
    if (id === "resub" && tags["msg-param-cumulative-months"] !== "0")
      extra += `, ${tags["msg-param-cumulative-months"]} мес.`;
    if (id === "subgift") extra = ` — ${TIER[tags["msg-param-sub-plan"]] || ""} для ${tags["msg-param-recipient-display-name"] || "?"}`;
    if (id === "raid") extra = ` — ${tags["msg-param-viewerCount"] || "?"} зрителей`;
    line.appendChild(document.createTextNode(" " + SUB_LABELS[id] + extra));
    chatEl.appendChild(line);
    while (chatEl.children.length > cfg.max) chatEl.removeChild(chatEl.firstChild);
  }

  function deleteMessage(id) {
    const m = chatEl.querySelector(`[data-mid="${CSS.escape(id)}"]`);
    if (m) m.classList.add("deleted");
  }
  function clearUser(uid) {
    if (!uid) { chatEl.innerHTML = ""; return; }
    chatEl.querySelectorAll(`[data-uid="${CSS.escape(uid)}"]`).forEach((m) => m.remove());
  }

  // ---------------------------------------------------------------- IRC
  function parseLine(line) {
    let tags = {};
    let rest = line;
    if (rest.startsWith("@")) {
      const sp = rest.indexOf(" ");
      const raw = rest.slice(1, sp);
      rest = rest.slice(sp + 1);
      for (const kv of raw.split(";")) {
        const eq = kv.indexOf("=");
        let v = eq < 0 ? "" : kv.slice(eq + 1);
        tags[eq < 0 ? kv : kv.slice(0, eq)] =
          v.replace(/\\s/g, " ").replace(/\\:/g, ";").replace(/\\r/g, "\r").replace(/\\n/g, "\n").replace(/\\\\/g, "\\");
      }
    }
    if (rest.startsWith(":")) {
      const sp = rest.indexOf(" ");
      tags.login = (rest.slice(1, sp).split("!")[0] || "").toLowerCase();
      rest = rest.slice(sp + 1);
    }
    let cmd, params = [];
    if (rest.includes(" :")) {
      const i = rest.indexOf(" :");
      params = rest.slice(0, i).split(" ");
      params.push(rest.slice(i + 2));
      cmd = params.shift();
    } else {
      params = rest.split(" ");
      cmd = params.shift();
    }
    return { tags, cmd, params };
  }

  const seenIds = new Set(); // чтобы сообщения из истории не задвоились с живыми
  function handleLine(line, fromHistory = false) {
    const { tags, cmd, params } = parseLine(line);
    if (tags.id && (cmd === "PRIVMSG" || cmd === "USERNOTICE")) {
      if (seenIds.has(tags.id)) return;
      seenIds.add(tags.id);
      if (seenIds.size > 2000) seenIds.clear();
    }
    if (cmd === "PRIVMSG") addMessage(tags, params[params.length - 1] || "");
    else if (cmd === "USERNOTICE" && !fromHistory) addNotice(tags);
    else if (cmd === "CLEARMSG") deleteMessage(tags["target-msg-id"]);
    else if (cmd === "CLEARCHAT" && !fromHistory) clearUser(tags["target-user-id"]);
    if (tags["room-id"]) maybeLoadChannelBadges(tags["room-id"]);
  }

  // Twitch IRC не отдаёт историю — берём последние сообщения с recent-messages.robotty.de
  async function loadHistory() {
    if (!cfg.history) return;
    try {
      const url = "https://recent-messages.robotty.de/api/v2/recent-messages/" +
        encodeURIComponent(cfg.channel) + "?limit=" + cfg.history +
        "&hide_moderation_messages=true&hide_moderated_messages=true";
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      const r = await fetch(url, { signal: ctl.signal });
      clearTimeout(timer);
      const data = await r.json();
      // ждём значки, но не дольше 3 секунд
      await Promise.race([badgesReady, new Promise((res) => setTimeout(res, 3000))]);
      const lines = (data.messages || []).filter((l) => l.includes(" PRIVMSG "));
      lines.slice(-cfg.history).forEach((l) => handleLine(l, true));
      dbg("история: " + lines.length + (data.error ? " (" + data.error + ")" : ""));
    } catch (e) {
      dbg("история недоступна");
    }
  }

  let backoff = 1000, ws = null, reconnectTimer = null;
  function connect() {
    const sock = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
    ws = sock;
    sock.onopen = () => {
      backoff = 1000;
      dbg("ws: подключено");
      sock.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      sock.send("PASS " + (cfg.oauth ? (cfg.oauth.startsWith("oauth:") ? cfg.oauth : "oauth:" + cfg.oauth) : "blah"));
      sock.send("NICK " + (cfg.nick || "justinfan" + (10000 + Math.floor(Math.random() * 89999))));
      sock.send("JOIN #" + cfg.channel);
    };
    sock.onmessage = (ev) => {
      for (const line of String(ev.data).split("\r\n")) {
        if (!line) continue;
        if (line.startsWith("PING")) { sock.send("PONG :tmi.twitch.tv"); continue; }
        handleLine(line);
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return; // соединение заменено при смене канала
      dbg("ws: переподключение через " + backoff / 1000 + "с");
      reconnectTimer = setTimeout(connect, backoff);
      backoff = Math.min(30000, backoff * 2);
    };
    sock.onerror = () => dbg("ws: ошибка");
  }

  function disconnect() {
    clearTimeout(reconnectTimer);
    const old = ws; ws = null;
    if (old) { old.onclose = null; try { old.close(); } catch (_) {} }
  }

  function startChannel() {
    chatEl.innerHTML = "";
    seenIds.clear();
    if (!cfg.channel) {
      const hint = el("msg");
      hint.textContent = "Укажите канал на странице настроек (http://127.0.0.1:8765/settings) или ?channel=ИМЯ в URL";
      chatEl.appendChild(hint);
      return;
    }
    loadChannelBadges();
    loadHistory().finally(connect);
  }
  function switchChannel() { disconnect(); startChannel(); }

  function maybeLoadChannelBadges(roomId) {
    if (!roomId || channelBadgesFor === roomId) return;
    channelBadgesFor = roomId;
    loadBadgeSet("https://api.ivr.fi/v2/twitch/badges/channel?id=" + roomId, badgeMaps.channel);
  }

  // ---------------------------------------------------------------- демо
  function demo() {
    const demoBadgePairs = [];
    for (const k of ["subscriber/0", "premium/1", "bits/1000", "sub-gifter/1", "turbo/1"]) {
      if (badgeMaps.global.has(k)) demoBadgePairs.push(k);
    }
    const pick = () => demoBadgePairs.length && Math.random() < .8
      ? demoBadgePairs.slice(0, 1 + Math.floor(Math.random() * 2)).join(",") : "";
    const users = [
      { n: "jootje90", c: "#7fff00" },
      { n: "markyM24", c: "#ff7a1a" },
      { n: "kio_xoxo", c: "#ff5cb8" },
      { n: "xQt0001", c: "#fdff00" },
      { n: "Neznaika", c: "#8a5cf6" },
    ];
    const phrases = [
      "put me on your team", "привет всем!", "Kappa", "лол что это было",
      "красиво сыграл, давай ещё", "PogChamp вот это момент", "какой трек играет?",
      "это самый длинный комментарий который я пишу просто чтобы проверить перенос строки в чате выглядит нормально",
    ];
    let i = 0;
    const step = () => {
      const u = users[Math.floor(Math.random() * users.length)];
      let text = phrases[Math.floor(Math.random() * phrases.length)];
      const tags = {
        "display-name": u.n, color: u.c, badges: pick(),
        id: "demo-" + (++i), "user-id": "d" + (i % users.length),
      };
      if (text === "Kappa") tags.emotes = "25:0-4";
      if (text === "PogChamp вот это момент") tags.emotes = "305954156:0-7";
      if (Math.random() < .3) {
        const u2 = users[Math.floor(Math.random() * users.length)];
        tags["reply-parent-display-name"] = u2.n;
        tags["reply-parent-msg-body"] = phrases[0];
      }
      addMessage(tags, text);
      setTimeout(step, 600 + Math.random() * 900);
    };
    setTimeout(step, 400);
  }

  // ---------------------------------------------------------------- старт
  let started = false;
  WidgetConfig.watch(WidgetConfig.profileFor("chat"), applyCfg).then(() => {
    started = true;
    if (cfg.demo) demo();
    else startChannel();
  });
})();
