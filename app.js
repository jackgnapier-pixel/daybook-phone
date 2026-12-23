"use strict";
// Daybook on a phone. This file is public and holds no data. It downloads the encrypted copy that the
// computer made, unlocks it here with a key that came by QR code, and shows it.
const DATA = "jackgnapier-pixel/daybook-data", NEWS = "jackgnapier-pixel/Personal-finance-app";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const usd = (cents, exact) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: exact ? 2 : 0, maximumFractionDigits: exact ? 2 : 0 });
const monthName = m => new Date(m + "-15T12:00").toLocaleDateString("en-US", { month: "long", year: "numeric" });
const dayName = d => new Date(d + "T12:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const state = { tab: "today", data: null, brief: null, month: 0, query: "", problem: "", photos: {}, busy: false };

// ---------- What is kept on this phone ----------

const store = (() => {
  const open = new Promise((ok, no) => {
    const r = indexedDB.open("daybook", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const run = (mode, fn) => open.then(db => new Promise((ok, no) => {
    const t = db.transaction("kv", mode), r = fn(t.objectStore("kv"));
    t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error);
  }));
  return { get: k => run("readonly", s => s.get(k)), set: (k, v) => run("readwrite", s => s.put(v, k)),
    del: k => run("readwrite", s => s.delete(k)), clear: () => run("readwrite", s => s.clear()) };
})();

// ---------- Fetching and unlocking ----------

class Problem extends Error { constructor(text, kind) { super(text); this.kind = kind; } }

async function github(token, repo, path, ref) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}${ref ? "?ref=" + ref : ""}`,
      { cache: "no-store", headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github.raw+json" } });
  } catch { throw new Problem("No connection", "offline"); }
  if (r.status === 404) throw new Problem("Not found", "gone");
  if (r.status === 401) throw new Problem("GitHub no longer accepts this phone's key. Make a new one on your computer and scan again.", "key");
  if (!r.ok) throw new Problem(`GitHub had a problem (${r.status}). Try again in a few minutes.`, "other");
  return new Uint8Array(await r.arrayBuffer());
}

async function unlock(key, blob) {
  if (new TextDecoder().decode(blob.slice(0, 3)) !== "DB1") throw new Problem("This copy was made by a newer Daybook. Close and reopen the app.", "other");
  let packed;
  try { packed = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(3, 15), additionalData: blob.slice(0, 3) }, key, blob.slice(15)); }
  catch { throw new Problem("This phone's code is out of date. Scan the new one from your computer.", "key"); }
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

function readCode(text) {
  const m = /^DAYBOOK1\.([\w-]{43})\.((?:github_pat_|ghp_)\w+)\.((?:github_pat_|ghp_)\w+)?$/.exec(text.trim());
  if (!m) return null;
  const raw = atob(m[1].replace(/-/g, "+").replace(/_/g, "/"));
  return { key: Uint8Array.from(raw, c => c.charCodeAt(0)), token: m[2], news: m[3] || "" };
}

async function connect(text) {
  const code = readCode(text);
  if (!code) throw new Problem("That isn't a Daybook code. Copy the whole thing from Phone in Daybook on your computer.");
  // Not extractable: the browser will use this key but never hand it back out.
  const key = await crypto.subtle.importKey("raw", code.key, "AES-GCM", false, ["decrypt"]);
  let blob;
  try { blob = await github(code.token, DATA, "daybook.bin"); }
  catch (e) { throw e.kind === "gone" ? new Problem("The copy isn't there yet. On your computer, open Phone and choose Send now.") : e; }
  const data = await unlock(key, blob);
  await store.clear();
  await Promise.all([store.set("key", key), store.set("token", code.token), store.set("news", code.news), store.set("blob", blob)]);
  navigator.storage?.persist?.();
  Object.assign(state, { data, brief: null, tab: "today", problem: "", month: latest(data) });
  draw(); refresh();
}
const latest = data => data.months.length - 1;

async function refresh(byHand) {
  if (state.busy) return;
  state.busy = true;
  state.checked = Date.now();
  const [key, token, news] = await Promise.all(["key", "token", "news"].map(store.get));
  try {
    if (!key) return;
    let changed = false, problem = "";
    try {
      const blob = await github(token, DATA, "daybook.bin"), data = await unlock(key, blob);
      if (data.made !== state.data?.made) {
        const month = state.data?.months[state.month]?.month;
        state.data = data; changed = true;
        const at = data.months.findIndex(m => m.month === month);
        state.month = at < 0 ? latest(data) : at;
        await store.set("blob", blob);
      }
    } catch (e) {
      if (e.kind === "gone") { // turned off on the computer, so nothing should stay here
        await store.clear();
        Object.assign(state, { data: null, brief: null, photos: {} });
        return setup("Phone access was turned off on your computer, so the copy on this phone was erased.");
      }
      if (!(e instanceof Problem)) throw e;
      problem = e.message;
    }
    if (news) {
      try {
        const raw = new TextDecoder().decode(await github(news, NEWS, "brief.json", "brief"));
        if (raw !== await store.get("brief")) { await store.set("brief", raw); await store.del("photos"); state.photos = {}; state.brief = JSON.parse(raw); changed = true; }
      } catch (e) { state.newsProblem = e.kind === "offline" ? "" : "The newest edition couldn't be downloaded."; }
    }
    if (changed || problem !== state.problem) { state.problem = problem; draw(); }
    if (byHand) toast(problem || "Up to date");
    if (state.brief) await photos(news);
  } catch { toast("Something went wrong. Close and reopen Daybook."); }
  finally { state.busy = false; }
}

const stories = b => [...(b.news || []), ...(b.sports?.teams || []), ...(b.sports?.leagues || [])];
const PHOTO = /^img\/[\w-]+\.(jpg|jpeg|png|webp)$/;
async function photos(token) {
  const saved = await store.get("photos") || {};
  const wanted = [...new Set(stories(state.brief).map(s => s.img || "").filter(i => PHOTO.test(i)))];
  let added = false;
  await Promise.all(wanted.map(async name => {
    if (!saved[name] && token) try { saved[name] = new Blob([await github(token, NEWS, name, "brief")]); added = true; } catch { return; }
    if (saved[name] && !state.photos[name]) state.photos[name] = URL.createObjectURL(saved[name]);
  }));
  if (added) await store.set("photos", saved);
  showPhotos();
}
const showPhotos = () => $$("img[data-photo]").forEach(i => { if (state.photos[i.dataset.photo]) i.src = state.photos[i.dataset.photo]; });

// ---------- Screens ----------

let toastTimer;
function toast(text) {
  const el = $("#toast"); el.textContent = text; el.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("on"), 4000);
}

const TABS = { today: "Today", money: "Money", news: "Newspaper" };
function draw() {
  $("#tabs").hidden = false;
  $("#tabs").innerHTML = Object.entries(TABS).map(([k, n]) => `<button data-tab="${k}" ${k === state.tab ? 'aria-current="page"' : ""}>${n}</button>`).join("");
  $("#page").innerHTML = { today, money, news }[state.tab]();
  showPhotos();
}

function status() {
  const made = new Date(state.data.made), today = made.toDateString() === new Date().toDateString();
  const when = made.toLocaleString("en-US", { ...(!today && { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
  return `<p class="state">${state.problem ? esc(state.problem) + ". " : ""}Sent from your computer ${today ? "today at " : ""}${when} <button data-do="refresh">Refresh</button></p>`;
}
const limitsLeft = m => m.groups.filter(g => g.limit).reduce((s, g) => s + g.limit - g.spent, 0);
const daysLeft = m => { const [y, mo] = m.month.split("-").map(Number); return new Date(y, mo, 0).getDate() - +localDay().slice(8); };

function today() {
  const m = state.data.months[latest(state.data)], b = state.brief, now = localDay().slice(0, 7) === m.month;
  const limited = m.groups.some(g => g.limit), left = limitsLeft(m);
  const fresh = b && b.date === localDay(), f = b?.first || {}, w = b?.weather?.[0], top = b?.news?.[0];
  return `<div class="head"><h1>${new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</h1></div>${status()}
    <div class="card"><p class="muted">${limited ? (left >= 0 ? "Left across your limits" : "Over your limits") : "Spent in " + monthName(m.month)}</p>
      <p class="big ${limited && left < 0 ? "over" : ""}">${usd(limited ? Math.abs(left) : m.spent)}</p>
      ${limited ? `<p>${usd(m.spent)} spent in ${monthName(m.month)}${now ? `, ${plural(daysLeft(m), "day")} to go` : ""}</p>` : ""}</div>
    ${m.ahead.length ? `<div class="card"><h2>Running higher than usual</h2><div class="rows">${m.ahead.slice(0, 3).map(a => `<div class="line"><span>${esc(a.name)}<small>Usually ${usd(a.usual)}${m.current ? " by now" : ""}</small></span><span class="num">+${usd(a.extra)}</span></div>`).join("")}</div></div>` : ""}
    ${fresh ? `<div class="card"><h2>Your day</h2><p>${esc(f.title)}</p>${f.time || f.place ? `<p class="muted">${esc([f.time, f.place].filter(Boolean).join(", "))}</p>` : ""}${f.leave ? `<p>${esc(f.leave)}</p>` : ""}
      ${(b.day || []).length ? `<div class="rows" style="margin-top:12px">${b.day.map(d => `<div><strong>${esc(d.when)}</strong> ${esc(d.what)}</div>`).join("")}</div>` : ""}</div>
      ${w ? `<div class="card"><h2>${esc(w.place)} weather</h2><p>${esc(w.later)}</p></div>` : ""}` : ""}
    ${top ? `<div class="card paper"><h2>${fresh ? "Top story" : "From your last edition, " + esc(b.date_label)}</h2>${story(top)}</div>` : ""}`;
}

function money() {
  const all = state.data.months, m = all[state.month], left = limitsLeft(m), limited = m.groups.some(g => g.limit);
  const cats = Object.fromEntries(state.data.categories.map(c => [c.id, c]));
  const txs = state.data.transactions.filter(t => t.date.startsWith(m.month));
  const group = t => { const c = cats[t.category_id]; return c ? c.parent_id || c.id : null; };
  const label = t => cats[t.category_id]?.name || "Needs a category";
  const tx = t => `<div class="line"><span>${esc(t.description)}<small>${dayName(t.date)}, ${esc(label(t))}</small></span><span class="num">${t.amount > 0 ? "+" : ""}${usd(Math.abs(t.amount), true)}</span></div>`;
  const groups = m.groups.filter(g => g.spent || g.limit).sort((a, b) => b.spent - a.spent).map(g => {
    const hot = g.limit && g.spent > g.limit, mine = txs.filter(t => group(t) === g.id);
    return `<details><summary><span class="line"><span class="name">${esc(g.name)}</span><span class="num">${usd(g.spent)}${g.limit ? `<span class="muted"> of ${usd(g.limit)}</span>` : ""}</span></span>
      ${g.limit ? `<span class="meter ${hot ? "hot" : ""}"><i style="width:${Math.max(0, Math.min(100, g.spent / g.limit * 100))}%"></i></span>` : ""}</summary>
      <div class="inside">${mine.length ? mine.map(tx).join("") : `<p class="muted">Nothing this month.</p>`}</div></details>`;
  }).join("");
  const q = state.query.toLowerCase();
  return `<div class="head"><h1>${monthName(m.month)}</h1><button class="pill" data-do="older" aria-label="Earlier month" ${state.month ? "" : "disabled"}>‹</button>
      <button class="pill" data-do="newer" aria-label="Later month" ${state.month < latest(state.data) ? "" : "disabled"}>›</button></div>${status()}
    <div class="card"><p class="muted">Spent</p><p class="big">${usd(m.spent)}</p>
      <p>${limited ? (left >= 0 ? `${usd(left)} left across your limits` : `<span class="over">${usd(-left)} over your limits</span>`) : ""}</p></div>
    <div class="two"><div class="card"><span class="muted">Income</span><strong>${usd(m.income)}</strong></div><div class="card"><span class="muted">Net</span><strong class="${m.net < 0 ? "over" : ""}">${usd(m.net)}</strong></div></div>
    <div class="card"><h2>Where it went</h2><div class="rows">${groups || `<p class="muted">Nothing added for this month.</p>`}
      ${m.uncategorised ? `<details><summary><span class="line"><span class="name">Needs a category</span><span class="num">${usd(m.uncategorised)}</span></span></summary><div class="inside">${txs.filter(t => t.category_id === null).map(tx).join("")}</div></details>` : ""}</div></div>
    <div class="card"><h2>All charges</h2><input id="q" type="search" placeholder="Search this month" aria-label="Search this month's charges" value="${esc(state.query)}">
      <div class="rows" id="txs" style="margin-top:14px">${txs.map(t => `<div data-name="${esc(t.description.toLowerCase())}" ${t.description.toLowerCase().includes(q) ? "" : "hidden"}>${tx(t)}</div>`).join("")}</div></div>`;
}

const web = url => /^https:\/\//i.test(url || "") ? esc(url) : "";
const out = (url, html) => web(url) ? `<a href="${web(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html;
function story(s, tag, cls = "") {
  return `<article class="story ${cls}">${PHOTO.test(s.img || "") ? `<figure><img data-photo="${esc(s.img)}" alt="${esc(s.alt || "")}">${s.credit ? `<figcaption>${esc(s.credit)}</figcaption>` : ""}</figure>` : ""}
    ${tag ? `<p class="tag">${esc(tag)}</p>` : ""}<h3>${out(s.url, esc(s.title))}</h3><p>${esc(s.desc)}</p>${s.next ? `<p><strong>${esc(s.next)}</strong></p>` : ""}${s.source ? `<p class="src">${esc(s.source)}</p>` : ""}</article>`;
}

function news() {
  const b = state.brief;
  if (!b) return `<div class="head"><h1>Newspaper</h1></div><div class="card"><h2>No edition yet</h2><p class="muted">${esc(state.newsProblem || "If the newspaper is connected on your computer, it will show here. Otherwise connect it there, then scan the phone code again.")}</p></div>`;
  const f = b.first || {}, [lead, ...rest] = b.news || [], hours = b.weather_hourly?.hours || [];
  const block = (title, html) => html ? `<section><h2>${esc(title)}</h2>${html}</section>` : "";
  return `<div class="card paper"><header class="mast"><h1>The Daybook</h1><p class="muted">${esc(b.updated_label || b.date_label)}</p></header>
    ${b.date !== localDay() ? `<p class="muted" style="margin-top:12px">Today's edition isn't in yet, so this is the latest one.</p>` : ""}
    ${block("Your day", `<h3>${esc(f.title || "Nothing on your calendar today")}</h3>${f.time || f.place ? `<p>${esc([f.time, f.place].filter(Boolean).join(", "))}</p>` : ""}${f.leave ? `<p><strong>${esc(f.leave)}</strong></p>` : ""}${f.leave_note ? `<p>${esc(f.leave_note)}</p>` : ""}
      ${(b.day || []).length ? `<dl style="margin-top:12px">${b.day.map(d => `<dt>${esc(d.when)}</dt><dd>${esc(d.what)}${d.where ? `<small>${esc(d.where)}</small>` : ""}</dd>`).join("")}</dl>` : ""}`)}
    ${block("Weather", (b.weather || []).map(w => `<h3>${esc(w.place)}: ${esc(w.now)}</h3><p>${esc(w.later)}</p><p class="muted">${esc(w.ahead)}</p>`).join("") +
      (hours.length ? `<div class="hours" tabindex="0" role="region" aria-label="Hourly forecast">${hours.map(h => `<div><small>${esc(h.day)}</small>${esc(h.time)}<strong>${esc(h.temp)}°</strong><small>${esc(h.cond)}</small><small>${+h.pop ? esc(h.pop) + "% rain" : ""}</small></div>`).join("")}</div>` : ""))}
    ${lead ? block("Top story", story(lead, lead.section, "lead")) : ""}
    ${[...new Set(rest.map(s => s.section))].map(sec => block(sec, rest.filter(s => s.section === sec).map(s => story(s)).join(""))).join("")}
    ${block("Your teams", (b.sports?.teams || []).map(s => story(s, s.team)).join(""))}
    ${block("Around the leagues", (b.sports?.leagues || []).map(s => story(s, s.league)).join(""))}
    ${block("Overnight mail", (b.mail || []).length ? `<dl>${b.mail.map(m => `<dt>${esc(m.from)}</dt><dd>${esc(m.what)}</dd>`).join("")}</dl>` : "<p>Nothing new overnight.</p>")}</div>`;
}

// ---------- Connecting ----------

const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
function setup(note = "") {
  $("#tabs").hidden = true;
  $("#page").innerHTML = `<div class="card setup"><img src="icon-192.png" alt=""><h1>Connect Daybook</h1>
    ${note ? `<p>${esc(note)}</p>` : ""}
    ${installed() ? "" : `<p><strong>Add this page to your home screen first</strong>, then open Daybook from the new icon. On iPhone, tap Share, then Add to Home Screen. On Android, open the browser menu and choose Add to Home screen or Install.</p>`}
    <ol><li>On your computer, open Daybook and click <strong>Phone</strong>.</li><li>Click <strong>Show code</strong>.</li><li>Scan it here.</li></ol>
    <div id="scan"><button class="pill solid" data-do="scan">Scan code</button></div>
    <details><summary><span class="name">Paste the code instead</span></summary><div class="inside"><textarea id="code" rows="3" aria-label="Code" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea><button class="pill" data-do="paste">Connect</button></div></details></div>`;
}

async function scan() {
  if (!window.jsQR) await new Promise((ok, no) => document.head.append(Object.assign(document.createElement("script"), { src: "jsQR.js", onload: ok, onerror: no })));
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 1280 } } }); }
  catch { throw new Problem("Daybook can't use the camera. Allow it in your phone's settings, or paste the code instead."); }
  const stop = () => stream.getTracks().forEach(t => t.stop());
  $("#scan").innerHTML = `<video playsinline muted></video>`;
  const video = $("#scan video"), canvas = document.createElement("canvas"), pen = canvas.getContext("2d", { willReadFrequently: true });
  video.srcObject = stream; await video.play();
  const look = async () => {
    if (!video.isConnected || document.hidden) { stop(); if (video.isConnected) setup(); return; }
    if (video.videoWidth) {
      canvas.width = video.videoWidth; canvas.height = video.videoHeight; pen.drawImage(video, 0, 0);
      const found = jsQR(pen.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
      if (found && readCode(found.data)) {
        stop(); $("#scan").innerHTML = `<p class="muted">Connecting…</p>`;
        return attempt(() => connect(found.data).catch(e => { setup(); throw e; }));
      }
    }
    setTimeout(look, 150);
  };
  look();
}

// ---------- Wiring ----------

const attempt = async fn => { try { return await fn(); } catch (e) { toast(e instanceof Problem ? e.message : "Something went wrong. Try again."); } };
const ACTIONS = { scan, paste: () => connect($("#code").value), refresh: () => refresh(true),
  older: () => { state.month--; draw(); }, newer: () => { state.month++; draw(); } };
document.addEventListener("click", e => {
  const tab = e.target.closest("[data-tab]"), act = e.target.closest("[data-do]");
  if (tab) { state.tab = tab.dataset.tab; draw(); scrollTo(0, 0); }
  if (act) attempt(ACTIONS[act.dataset.do]);
});
document.addEventListener("input", e => {
  if (e.target.id !== "q") return;
  state.query = e.target.value;
  $$("#txs > div").forEach(d => { d.hidden = !d.dataset.name.includes(state.query.toLowerCase()); });
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.data && Date.now() - (state.checked || 0) > 30e3) refresh(); });
addEventListener("online", () => { if (state.data) refresh(); });

(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  const [key, blob, brief] = await Promise.all(["key", "blob", "brief"].map(store.get));
  if (!key) return setup();
  try { state.data = await unlock(key, blob); } catch { return setup("The copy on this phone couldn't be opened. Connect again to get a new one."); }
  state.month = latest(state.data);
  if (brief) state.brief = JSON.parse(brief);
  draw();
  refresh();
})();
