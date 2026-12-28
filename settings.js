(() => {
  const { SCHEMA, PROFILES, defaults, clean } = WidgetConfig;
  const $ = (s) => document.querySelector(s);
  const form = $("#form"), frame = $("#preview"), statusEl = $("#status");
  let saved = { profiles: {} }, profile = null, values = {};
  const saveTimers = {};

  const kindOf = (p) => PROFILES[p].kind;
  const status = (text, cls = "") => { statusEl.textContent = text; statusEl.className = "status " + cls; };

  // ------------------------------------------------------------ вкладки
  for (const [key, p] of Object.entries(PROFILES)) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = p.title; b.dataset.p = key;
    b.onclick = () => select(key);
    $("#tabs").appendChild(b);
  }

  function select(p) {
    if (!PROFILES[p]) p = "chat";
    profile = p;
    history.replaceState(null, "", "#" + p);
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.p === p));
    values = Object.assign(defaults(p), clean(kindOf(p), saved.profiles[p] || {}));
    render();
    const info = PROFILES[p];
    const url = location.origin + info.url + (kindOf(p) === "chat" && !values.channel ? "?channel=ИМЯ_КАНАЛА" : "");
    $("#obsUrl").textContent = url;
    $("#obsHint").textContent = `Размер источника: ${info.size[0]} × ${info.size[1]} (или больше). «Пользовательский CSS» — пустой.`;
    const sep = info.url.includes("?") ? "&" : "?";
    frame.style.width = info.size[0] + "px";
    frame.style.height = info.size[1] + "px";
    frame.src = info.url + sep + "demo=1&profile=" + p;
  }

  // ------------------------------------------------------------ форма
  function render() {
    form.innerHTML = "";
    const groups = new Map();
    for (const f of SCHEMA[kindOf(profile)]) {
      if (!groups.has(f.g)) {
        const fs = document.createElement("fieldset");
        fs.innerHTML = `<legend>${f.g}</legend>`;
        form.appendChild(fs);
        groups.set(f.g, fs);
      }
      groups.get(f.g).appendChild(field(f));
    }
    refreshVisibility();
  }

  function field(f) {
    const row = document.createElement("div");
    row.className = "row"; row.dataset.k = f.k;
    const id = "f-" + f.k;
    const label = `<label for="${id}">${f.label}</label>`;
    const v = values[f.k];
    if (f.t === "num") {
      row.innerHTML = `${label}<span></span><div class="range">
        <input type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${v}">
        <input type="number" id="${id}" min="${f.min}" max="${f.max}" step="${f.step}" value="${v}">
        <span class="unit">${f.unit || ""}</span></div>`;
      const [rng, numIn] = row.querySelectorAll("input");
      rng.oninput = () => { numIn.value = rng.value; change(f.k, parseFloat(rng.value)); };
      numIn.oninput = () => { const n = parseFloat(numIn.value); if (Number.isFinite(n)) { rng.value = n; change(f.k, n); } };
    } else if (f.t === "bool") {
      row.innerHTML = `${label}<span class="switch"><input type="checkbox" id="${id}" ${v ? "checked" : ""}><span></span></span>`;
      const cb = row.querySelector("input");
      cb.onchange = () => change(f.k, cb.checked);
    } else if (f.t === "select") {
      row.innerHTML = `${label}<select id="${id}">${f.opts.map(([val, txt]) =>
        `<option value="${val}" ${val === v ? "selected" : ""}>${txt}</option>`).join("")}</select>`;
      const sel = row.querySelector("select");
      sel.onchange = () => change(f.k, sel.value);
    } else if (f.t === "text") {
      row.classList.add("wide");
      row.innerHTML = `${label}<input type="text" id="${id}" placeholder="${f.ph || ""}">`;
      const inp = row.querySelector("input");
      inp.value = v;
      inp.oninput = () => change(f.k, inp.value);
    } else if (f.t === "accent") {
      const auto = !/^#[0-9a-f]{6}$/i.test(v);
      row.innerHTML = `${label}<div class="accent">
        <label><input type="checkbox" ${auto ? "checked" : ""}> из обложки</label>
        <input type="color" id="${id}" value="${auto ? "#b08cff" : v}" ${auto ? "disabled" : ""}></div>`;
      const [cb, color] = row.querySelectorAll("input");
      const upd = () => { color.disabled = cb.checked; change(f.k, cb.checked ? "auto" : color.value); };
      cb.onchange = upd; color.oninput = upd;
    }
    if (f.note) row.insertAdjacentHTML("beforeend", `<div class="note">${f.note}</div>`);
    return row;
  }

  function refreshVisibility() {
    for (const f of SCHEMA[kindOf(profile)]) {
      const row = form.querySelector(`.row[data-k="${f.k}"]`);
      if (row) row.classList.toggle("hidden", !!f.when && !f.when(values));
    }
  }

  // ------------------------------------------------------------ применение и сохранение
  function pushPreview() {
    frame.contentWindow?.postMessage({ type: "widget-cfg", profile, values }, "*");
  }
  frame.addEventListener("load", pushPreview);

  function change(k, v) {
    values[k] = v;
    refreshVisibility();
    pushPreview();
    const p = profile, snap = Object.assign({}, values);
    clearTimeout(saveTimers[p]);
    status("…");
    saveTimers[p] = setTimeout(() => save(p, snap), 250);
  }

  async function post(body) {
    const r = await fetch("/api/settings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(await r.text());
  }

  async function save(p, vals) {
    const v = clean(kindOf(p), vals);
    try {
      await post({ profile: p, values: v });
      saved.profiles[p] = v;
      status("Сохранено ✓", "ok");
    } catch (e) {
      status("Не сохранилось: сервер не отвечает", "err");
    }
  }

  $("#reset").onclick = async () => {
    if (!confirm(`Сбросить настройки «${PROFILES[profile].title}» к стандартным?`)) return;
    try {
      await post({ profile, reset: true });
      delete saved.profiles[profile];
      select(profile);
      pushPreview();
      status("Сброшено ✓", "ok");
    } catch (e) { status("Не получилось сбросить", "err"); }
  };

  $("#copy").onclick = async () => {
    try { await navigator.clipboard.writeText($("#obsUrl").textContent); status("Адрес скопирован ✓", "ok"); }
    catch (_) { status("Скопируйте адрес вручную", "err"); }
  };

  document.querySelectorAll("#bgs button").forEach((b) => b.onclick = () => {
    document.querySelectorAll("#bgs button").forEach((x) => x.classList.toggle("on", x === b));
    $("#previewBox").className = "preview bg-" + b.dataset.bg;
  });

  // ------------------------------------------------------------ старт
  (async () => {
    try {
      const r = await fetch("/api/settings", { cache: "no-store" });
      saved = await r.json();
      saved.profiles = saved.profiles || {};
    } catch (_) {
      status("Сервер не запущен — запустите start.bat", "err");
    }
    select(location.hash.slice(1) || "chat");
  })();
})();
