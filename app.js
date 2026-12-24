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
const state = { tab: "today", data: null, brief: null, month: 0, query: "", filter: "", noRent: localStorage.getItem("noRent") === "1", problem: "", photos: {}, busy: false, copy: null, outbox: [] };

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

async function github(token, repo, path, ref, body) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}${ref ? "?ref=" + ref : ""}`,
      { cache: "no-store", ...(body && { method: "PUT", body: JSON.stringify(body) }), headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github.raw+json" } });
  } catch { throw new Problem("No connection", "offline"); }
  if (r.status === 404) throw new Problem("Not found", "gone");
  if (r.status === 401) throw new Problem("GitHub no longer accepts this phone's key. Make a new one on your computer and scan again.", "key");
  if (r.status === 409) throw new Problem("GitHub was busy. Trying again shortly.", "busy");
  if (r.status === 422 && body) throw new Problem("Already there", "exists");
  if (!r.ok) throw new Problem(`GitHub had a problem (${r.status}). Try again in a few minutes.`, "other");
  return new Uint8Array(await r.arrayBuffer());
}

async function unlock(key, blob) {
  if (!["DB1", "DE1"].includes(new TextDecoder().decode(blob.slice(0, 3)))) throw new Problem("This copy was made by a newer Daybook. Close and reopen the app.", "other");
  let packed;
  try { packed = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(3, 15), additionalData: blob.slice(0, 3) }, key, blob.slice(15)); }
  catch { throw new Problem("This phone's code is out of date. Scan the new one from your computer.", "key"); }
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

async function lock(key, value) {
  const kind = new TextEncoder().encode("DE1"), iv = crypto.getRandomValues(new Uint8Array(12));
  const packed = await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: kind }, key, packed));
  const out = new Uint8Array(15 + sealed.length);
  out.set(kind); out.set(iv, 3); out.set(sealed, 15);
  return out;
}

// ---------- Changes made here ----------
// Each one waits in the outbox, goes to GitHub as an encrypted file, and leaves the outbox once a copy
// from the computer says it was applied. Until then it is drawn on top of that copy.

async function change(edit) {
  const key = await store.get("key");
  if (!key.usages.includes("encrypt")) { setup("Editing is new. Scan the code from your computer once more to turn it on."); return false; }
  state.outbox.push({ id: crypto.randomUUID(), ...edit });
  await saveOutbox(key);
  rebuild(); draw();
  sendOutbox().then(draw);
  return true;
}
const saveOutbox = async key => store.set("outbox", await lock(key, state.outbox));

let sending = Promise.resolve();
const sendOutbox = () => sending = sending.then(sendWaiting, sendWaiting);
async function sendWaiting() {
  const [key, token] = await Promise.all(["key", "token"].map(store.get));
  if (!key?.usages.includes("encrypt")) return;
  // The file name is fixed before the first try, so a retry can never make a second file.
  const fresh = state.outbox.filter(e => !e.file);
  if (fresh.length) {
    const file = `${String(Date.now()).padStart(14, "0")}-${fresh[0].id}`;
    fresh.forEach(e => { e.file = file; });
    await saveOutbox(key);
  }
  for (const file of new Set(state.outbox.filter(e => !e.sent).map(e => e.file))) {
    const batch = state.outbox.filter(e => e.file === file);
    const bytes = await lock(key, batch.map(({ file, sent, ...e }) => e));
    const body = { message: "Update", content: btoa(String.fromCharCode(...bytes)) };
    for (let tries = 1; ; tries++) {
      try { await github(token, DATA, `edits/${file}.bin`, "", body); break; }
      catch (e) {
        if (e.kind === "exists") break;
        if (e.kind !== "busy" || tries === 4) return;
        await new Promise(r => setTimeout(r, 700 * tries));
      }
    }
    batch.forEach(e => { e.sent = true; });
    await saveOutbox(key);
  }
}

const NONE = { rent: 0, spent: 0, income: 0, net: 0, uncategorised: 0, ahead: [], recurring: [], trend: [], current: false };
const isRent = c => c?.kind === "expense" && c.name.trim().toLowerCase() === "rent";
function rebuild() {
  const data = structuredClone(state.copy), cats = Object.fromEntries(data.categories.map(c => [c.id, c]));
  const month = name => {
    let m = data.months.find(m => m.month === name);
    if (!m) { // a new month the computer hasn't summed up yet
      m = { ...NONE, month: name, groups: data.months.at(-1).groups.map(g => ({ ...g, spent: 0, subs: g.subs.filter(s => s.id !== g.id).map(s => ({ ...s, spent: 0 })) })) };
      data.months.push(m); data.months.sort((a, b) => a.month < b.month ? -1 : 1);
    }
    return m;
  };
  const tally = (t, sign) => {
    const m = month(t.date.slice(0, 7)), c = cats[t.category_id], amount = t.amount * sign;
    if (c?.kind === "income") m.income += amount;
    else if (c?.kind === "expense" || (!c && t.amount < 0)) {
      m.spent -= amount;
      if (isRent(c)) m.rent -= amount;
      const g = c && m.groups.find(g => g.id === (c.parent_id || c.id));
      if (!g) m.uncategorised -= amount;
      else {
        g.spent -= amount;
        let line = g.subs.find(s => s.id === c.id);
        if (!line && g.subs.length) g.subs.push(line = { id: c.id, name: "Everything else", spent: 0 });
        if (line) line.spent -= amount;
      }
    }
    m.net = m.income - m.spent;
  };
  month(localDay().slice(0, 7));
  const applied = new Set(data.applied || []);
  data.todos ||= [];
  state.dated = !(data.version >= 2);
  state.old = !data.calendar; // an older Daybook on the Mac, which would lose what it doesn't know
  const plan = data.calendar ||= { connected: false }, place = (ev, w) => Object.assign(ev, { allDay: w.allDay, start: w.start, end: w.allDay ? addDays(w.end, 1) : w.end });
  data.fitness ||= { days: [], workouts: [], updated: null };
  for (const e of state.outbox) {
    if (applied.has(e.id)) continue;
    if (e.op === "todo-add") { data.todos.push({ id: e.id, text: e.text, done: false }); continue; }
    if (e.op === "todo-tick") { data.todos.forEach(t => { if (t.id === e.todo) t.done = e.done; }); continue; }
    if (e.op === "todo-delete") { data.todos = data.todos.filter(t => t.id !== e.todo); continue; }
    if (e.op === "category-add") {
      if (data.categories.some(c => c.parent_id === e.parent_id && c.name.toLowerCase() === e.name.toLowerCase())) continue;
      data.categories.push(cats[e.id] = { id: e.id, parent_id: e.parent_id, name: e.name, kind: "expense" });
      data.months.forEach(m => e.parent_id ? m.groups.find(g => g.id === e.parent_id)?.subs.push({ id: e.id, name: e.name, spent: 0 })
        : m.groups.push({ id: e.id, name: e.name, spent: 0, limit: null, average: null, subs: [] }));
      continue;
    }
    if (e.op === "category-delete") {
      const gone = new Set(data.categories.filter(c => c.id === e.category_id || c.parent_id === e.category_id).map(c => c.id)), was = cats[e.category_id], to = cats[e.move_to];
      if (!was) continue;
      data.transactions.forEach(t => { if (gone.has(t.category_id)) t.category_id = to ? to.id : null; });
      data.categories = data.categories.filter(c => !gone.has(c.id)); gone.forEach(id => delete cats[id]);
      for (const m of data.months) {
        const g = m.groups.find(g => g.id === (was.parent_id || was.id));
        if (!g) continue;
        const moved = was.parent_id ? g.subs.find(s => s.id === was.id)?.spent || 0 : g.spent;
        if (was.parent_id) { g.subs = g.subs.filter(s => s.id !== was.id); g.spent -= moved; } else m.groups = m.groups.filter(x => x !== g);
        if (isRent(was)) m.rent -= moved;
        if (isRent(to)) m.rent += moved;
        m.ahead = m.ahead.filter(a => !gone.has(a.id));
        const into = to && m.groups.find(g => g.id === (to.parent_id || to.id));
        if (!into) { m.uncategorised += moved; continue; }
        into.spent += moved;
        let line = into.subs.find(s => s.id === to.id);
        if (!line && into.subs.length && moved) into.subs.push(line = { id: to.id, name: "Everything else", spent: 0 });
        if (line) line.spent += moved;
      }
      continue;
    }
    if (e.op.startsWith("event-")) {
      if (!plan.events) continue;
      const { when, ...rest } = e.event, on = plan.events.findIndex(x => x.id === rest.id && x.calendar === rest.calendar);
      if (e.op === "event-add") {
        const c = plan.calendars.find(c => c.id === rest.calendar);
        plan.events.push(place({ ...rest, id: e.id.replaceAll("-", ""), calendarName: c?.name, color: c?.color || "#00857c", editable: true, removable: true, host: true }, when));
      } else if (e.op === "event-delete") plan.events = plan.events.filter(x => x.calendar !== rest.calendar || (x.id !== rest.id && !(rest.series && x.series === rest.series)));
      else if (on >= 0) { Object.assign(plan.events[on], rest); if (when) place(plan.events[on], when); }
      continue;
    }
    if (e.op === "limit") { data.months.forEach(m => m.groups.forEach(g => { if (g.id === e.category_id) g.limit = e.cents; })); continue; }
    if (e.op === "add") {
      const t = { id: e.id, date: e.date, description: e.description, amount: e.amount, account: "Added on phone", category_id: e.category_id };
      data.transactions.push(t); tally(t, 1); continue;
    }
    const at = data.transactions.findIndex(t => t.id === e.transaction);
    if (at < 0) continue;
    const t = data.transactions[at];
    tally(t, -1);
    if (e.op === "delete") data.transactions.splice(at, 1);
    else { t.category_id = e.category_id; tally(t, 1); }
  }
  data.todos.sort((a, b) => a.done - b.done);
  data.transactions.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  cal.data = plan.connected ? plan : null;
  const was = state.data?.months[state.month]?.month;
  state.data = data;
  const at = data.months.findIndex(m => m.month === was);
  state.month = at < 0 ? latest(data) : at;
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
  const key = await crypto.subtle.importKey("raw", code.key, "AES-GCM", false, ["encrypt", "decrypt"]);
  let blob;
  try { blob = await github(code.token, DATA, "daybook.bin"); }
  catch (e) { throw e.kind === "gone" ? new Problem("The copy isn't there yet. On your computer, open Phone and choose Send now.") : e; }
  const data = await unlock(key, blob);
  // Changes that never reached the computer survive a new code. Sending one twice does no harm.
  const applied = new Set(data.applied || []);
  state.outbox = state.outbox.filter(e => !applied.has(e.id)).map(({ file, sent, ...e }) => e);
  await store.clear();
  await saveOutbox(key);
  await Promise.all([store.set("key", key), store.set("token", code.token), store.set("news", code.news), store.set("blob", blob)]);
  navigator.storage?.persist?.();
  Object.assign(state, { copy: data, data: null, brief: null, tab: "today", problem: "" });
  rebuild(); draw(); refresh();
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
    await sendOutbox();
    try {
      const blob = await github(token, DATA, "daybook.bin"), data = await unlock(key, blob);
      if (data.made !== state.copy?.made) {
        state.copy = data; changed = true;
        await store.set("blob", blob);
        const applied = new Set(data.applied || []), left = state.outbox.filter(e => !applied.has(e.id));
        if (left.length < state.outbox.length) { state.outbox = left; await saveOutbox(key); }
        rebuild();
      }
    } catch (e) {
      if (e.kind === "gone") { // turned off on the computer, so nothing should stay here
        await store.clear();
        Object.assign(state, { data: null, copy: null, outbox: [], brief: null, photos: {} });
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
    changed ||= problem !== state.problem;
    state.problem = problem;
    if (changed && !$("#sheet").open) draw();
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
  const el = $("#toast"); el.textContent = text;
  if (el.matches(":popover-open")) el.hidePopover(); // shown again so it sits above an open form
  el.showPopover(); el.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.classList.remove("on"); el.hidePopover(); }, 4000);
}

const TABS = { today: "Today", calendar: "Calendar", money: "Budget", news: "Newspaper", fitness: "Fitness" };
function draw() {
  $("#tabs").hidden = false;
  $("#tabs").innerHTML = Object.entries(TABS).map(([k, n]) => `<button data-tab="${k}" ${k === state.tab ? 'aria-current="page"' : ""}>${n}</button>`).join("");
  const typing = $("#newtodo")?.value, focused = document.activeElement?.id === "newtodo";
  const open = $$("details[open][data-g]").map(d => d.dataset.g), y = scrollY;
  $("#page").innerHTML = { today, calendar, money, news, fitness }[state.tab]();
  if (state.tab === "fitness") drawTrend();
  if (state.tab === "money") pickTxs();
  $$("details[data-g]").forEach(d => { d.open = open.includes(d.dataset.g); });
  if (typing && $("#newtodo")) $("#newtodo").value = typing;
  if (focused) $("#newtodo")?.focus();
  scrollTo(0, y);
  showPhotos();
}

function status() {
  const unsent = state.outbox.filter(e => !e.sent).length, sent = state.outbox.length - unsent;
  const pending = unsent ? `${plural(unsent, "change")} will send when you're online. ` : sent ? `${plural(sent, "change")} waiting for Daybook to open on your computer. ` : "";
  const made = new Date(state.data.made), today = made.toDateString() === new Date().toDateString();
  const when = made.toLocaleString("en-US", { ...(!today && { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
  return `<p class="state">${state.problem ? esc(state.problem.replace(/\.$/, "")) + ". " : ""}${state.data.problem ? esc(state.data.problem) + " " : ""}${pending}Sent from your computer ${today ? "today at " : ""}${when} <button data-do="refresh">Refresh</button></p>`;
}
const limitsLeft = m => m.groups.filter(g => g.limit).reduce((s, g) => s + g.limit - g.spent, 0);
const daysLeft = m => { const [y, mo] = m.month.split("-").map(Number); return new Date(y, mo, 0).getDate() - +localDay().slice(8); };

function todoCard() {
  const list = state.data.todos, left = list.filter(t => !t.done).length;
  return `<div class="card" id="todo"><header><h2>To do</h2>${list.length ? `<span class="muted">${left ? `${left} left` : "All done"}</span>` : ""}</header>
    <form id="addtodo"><input id="newtodo" maxlength="200" placeholder="Add something to do" aria-label="Add something to do" autocomplete="off" enterkeyhint="done"><button class="pill solid">Add</button></form>
    <ul class="todos">${list.map(t => `<li data-todo="${esc(t.id)}" class="${t.done ? "done" : ""}"><label><input type="checkbox" ${t.done ? "checked" : ""}><span>${esc(t.text)}</span></label><button data-do="deltodo" aria-label="Delete ${esc(t.text)}">✕</button></li>`).join("")}</ul></div>`;
}

function today() {
  const b = state.brief, fresh = b && b.date === localDay(), f = b?.first || {}, w = b?.weather?.[0], top = b?.news?.find(s => s.section !== BUSINESS);
  const ahead = fresh ? hoursAhead(b.weather_hourly?.hours || []) : [], c = cal.data;
  return `<div class="bar"><h1>${new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</h1></div>${status()}
    ${todoCard()}
    ${top ? `<div class="card front paper"><header><h2>${fresh ? "Top story" : "From your last edition"}</h2><button class="link" data-tab="news">Open the newspaper</button></header>${story(top)}${market(b.market)}</div>` : ""}
    ${c ? `<div class="card">${yourDay(c.events, fresh ? f.leave : "", `<button class="link" data-tab="calendar">Open calendar</button>`)}</div>`
      : fresh ? `<div class="card"><header><h2>Your day</h2></header><p>${esc(f.title)}</p>${f.time || f.place ? `<p class="muted">${esc([f.time, f.place].filter(Boolean).join(", "))}</p>` : ""}${f.leave ? `<p>${esc(f.leave)}</p>` : ""}
        ${(b.day || []).length ? `<div class="list">${b.day.map(d => `<div><span>${esc(d.what)}</span><span class="muted">${esc(d.when)}</span></div>`).join("")}</div>` : ""}</div>` : ""}
    ${fresh && w ? `<div class="card"><header><h2>${esc(w.place)} weather</h2></header><p>${esc(w.later)}</p>${ahead.length ? hourCards(ahead, true) : ""}</div>` : ""}`;
}

function calendar() {
  cal.day ||= localDay(); cal.month ||= cal.day.slice(0, 7);
  const c = cal.data;
  if (!c) return `<div class="bar"><h1>Calendar</h1></div>${status()}<div class="card empty"><h2>Your Google Calendar</h2><p>Connect it under Calendar in Daybook on your computer, and it will show here too.</p></div>`;
  const last = shift(c.end.slice(0, 7), -1);
  return `<div class="bar"><h1>${new Date(cal.month + "-15T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" })}</h1>
      <button class="pill" data-do="calmove" data-by="-1" aria-label="Previous month" ${cal.month > c.start.slice(0, 7) ? "" : "disabled"}>‹</button><button class="pill" data-do="calmove" data-by="1" aria-label="Next month" ${cal.month < last ? "" : "disabled"}>›</button>
      <button class="pill" data-do="caltoday">Today</button><button class="pill solid" data-do="newevent" aria-label="Add event">Add</button></div>${status()}
    ${c.error ? `<div class="card"><p>${esc(c.error)}</p></div>` : ""}
    ${calendarBody(cal.month === last ? `<p class="muted synced">Your phone keeps events through ${monthName(last)}.</p>` : "")}`;
}

function fitness() {
  const f = state.data.fitness, when = f.updated && new Date(f.updated).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `<div class="bar"><h1>Fitness</h1></div>${status()}${f.updated ? fitnessBody(f, `<p class="muted synced">Your computer last heard from Garmin ${when}.</p>`)
    : `<div class="card empty"><h2>Your Garmin data</h2><p>Connect it under Fitness in Daybook on your computer, and it will show here too.</p></div>`}`;
}

function money() {
  const all = state.data.months, m = all[state.month], left = limitsLeft(m), limited = m.groups.some(g => g.limit);
  const cats = Object.fromEntries(state.data.categories.map(c => [c.id, c]));
  const txs = state.data.transactions.filter(t => t.date.startsWith(m.month));
  const label = t => cats[t.category_id]?.name || "Needs a category";
  const tx = t => `<button class="line tx" data-do="edit" data-id="${t.id}"><span>${esc(t.description)}<small>${dayName(t.date)}, ${esc(label(t))}</small></span><span class="num">${t.amount > 0 ? "+" : ""}${usd(Math.abs(t.amount), true)}</span></button>`;
  const charges = id => { const mine = txs.filter(t => t.category_id === id && (id !== null || t.amount < 0)); return mine.length ? mine.map(tx).join("") : `<p class="muted">Nothing this month.</p>`; };
  const rent = rentButton(m, state.noRent), off = rent && state.noRent, shown = withoutRent(m, off);
  const groups = highFirst(m.groups).map(g => {
    const hot = g.limit && g.spent > g.limit;
    const hint = g.limit ? (hot ? `<span class="over">${usd(g.spent - g.limit)} over your limit</span>` : `${usd(g.limit - g.spent)} left`) : g.average ? `Usually ${usd(g.average)} a month` : "";
    return `<details data-g="${g.id}"><summary><span class="line"><span class="name">${esc(g.name)}</span><span class="num">${usd(g.spent)}${g.limit ? `<span class="muted"> of ${usd(g.limit)}</span>` : ""}</span></span>
      ${g.limit ? `<span class="meter ${hot ? "hot" : ""}"><i style="width:${Math.max(0, Math.min(100, g.spent / g.limit * 100))}%"></i></span>` : ""}${hint ? `<small class="hint">${hint}</small>` : ""}</summary>
      <div class="inside">${g.subs.length ? highFirst(g.subs).map(s => `<details class="sub" data-g="s${s.id}"><summary><span class="line"><span class="name">${esc(s.name)}</span><span class="num">${usd(s.spent, true)}</span></span></summary><div class="inside">${charges(s.id)}${s.id === g.id ? "" : `<button class="link" data-do="delcat" data-id="${s.id}">Delete ${esc(s.name)}</button>`}</div></details>`).join("") : charges(g.id)}
        <div class="ends"><button class="pill" data-do="limit" data-id="${g.id}">${g.limit ? "Change limit" : "Set a limit"}</button><button class="pill" data-do="category" data-id="${g.id}">Add subcategory</button></div><button class="link" data-do="delcat" data-id="${g.id}">Delete category</button></div></details>`;
  }).join("");
  const q = state.query.toLowerCase(), tall = Math.max(1, ...shown.trend.map(t => t.spent));
  return `<div class="bar"><h1>${monthName(m.month)}</h1><button class="pill" data-do="older" aria-label="Previous month" ${state.month ? "" : "disabled"}>‹</button>
      <button class="pill" data-do="newer" aria-label="Next month" ${state.month < latest(state.data) ? "" : "disabled"}>›</button><button class="pill solid" data-do="add" aria-label="Add by hand">Add</button></div>${status()}
    <div class="card"><p class="muted between"><span>Spent${off ? ", without rent" : ""}</span>${rent}</p><p class="big">${usd(shown.spent)}</p>
      <p>${limited ? `${left >= 0 ? `${usd(left)} left across your limits` : `<span class="over">${usd(-left)} over your limits</span>`}${m.month === localDay().slice(0, 7) ? `, ${plural(daysLeft(m), "day")} to go` : ""}` : ""}</p></div>
    <div class="two"><div class="card"><span class="muted">Income</span><strong>${usd(m.income)}</strong></div><div class="card"><span class="muted">Net</span><strong class="${m.net < 0 ? "over" : ""}">${usd(m.net)}</strong></div></div>
    <div class="card"><header><h2>Where it went</h2><button class="link" data-do="category">Add category</button></header><div class="rows">${groups}
      ${m.uncategorised ? `<details data-g="none"><summary><span class="line"><span class="name">Needs a category</span><span class="num">${usd(m.uncategorised)}</span></span></summary><div class="inside">${charges(null)}</div></details>` : ""}</div></div>
    ${m.ahead.length ? `<div class="card"><header><h2>Running higher than usual</h2></header><div class="list">${m.ahead.map(a => `<div><span>${esc(a.name)}<small>${usd(a.now)}, usually ${usd(a.usual)}${m.current ? " by now" : ""}</small></span><span class="num">+${usd(a.extra)}</span></div>`).join("")}</div></div>` : ""}
    ${m.recurring.length ? `<div class="card"><header><h2>Repeat charges</h2><span class="muted">${usd(m.recurring.reduce((s, r) => s + r.amount, 0))} a month</span></header>
      <div class="list">${m.recurring.map(r => `<div><span>${esc(r.name)}<small>${usd(r.yearly)} a year</small></span><span class="num">${usd(r.amount, true)}</span></div>`).join("")}</div></div>` : ""}
    ${m.trend.filter(t => t.has_data).length > 1 ? `<div class="card"><header><h2>Spending by month${off ? ", without rent" : ""}</h2>${rent}</header><div class="bars">${shown.trend.map(t => `<div><span class="num">${t.has_data ? usd(t.spent) : ""}</span><i class="${t.month === m.month ? "" : "soft"}" style="height:${Math.max(0, t.spent) / tall * 120}px"></i><small>${new Date(t.month + "-15T12:00").toLocaleDateString("en-US", { month: "short" })}</small></div>`).join("")}</div></div>` : ""}
    <div class="card"><header><h2>Transactions</h2></header><div class="find"><input id="q" type="search" placeholder="Search" aria-label="Search this month's charges" value="${esc(state.query)}">
        <select id="f" aria-label="Filter by category">${filterOptions(state.data.categories, state.filter, txs.filter(t => t.category_id === null).length)}</select></div><div id="total"></div>
      <div class="rows" id="txs">${txs.map(t => `<div data-id="${t.id}">${tx(t)}</div>`).join("")}</div></div>`;
}

const web = url => /^https:\/\//i.test(url || "") ? esc(url) : "";
const out = (url, html) => web(url) ? `<a href="${web(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html;
function story(s, tag, cls = "") {
  return `<article class="story ${cls}">${PHOTO.test(s.img || "") ? `<figure><img data-photo="${esc(s.img)}" alt="${esc(s.alt || "")}">${s.credit ? `<figcaption>${esc(s.credit)}</figcaption>` : ""}</figure>` : ""}
    ${tag ? `<p class="tag">${esc(tag)}</p>` : ""}<h3>${out(s.url, esc(s.title))}</h3><p>${esc(s.desc)}</p>${s.next ? `<p><strong>${esc(s.next)}</strong></p>` : ""}${s.source ? `<p class="src">${esc(s.source)}</p>` : ""}</article>`;
}

function news() {
  const b = state.brief;
  if (!b) return `<div class="bar"><h1>Newspaper</h1></div><div class="card"><h2>No edition yet</h2><p class="muted">${esc(state.newsProblem || "If the newspaper is connected on your computer, it will show here. Otherwise connect it there, then scan the phone code again.")}</p></div>`;
  const business = (b.news || []).filter(s => s.section === BUSINESS), [lead, ...rest] = (b.news || []).filter(s => s.section !== BUSINESS), hours = b.weather_hourly?.hours || [];
  const block = (title, html) => html ? `<section><h2>${esc(title)}</h2>${html}</section>` : "";
  return `<div class="card paper"><header class="mast"><h1>The Daybook</h1><p class="muted">${esc(b.updated_label || b.date_label)}</p></header>
    ${b.date !== localDay() ? `<p class="muted" style="margin-top:12px">Today's edition isn't in yet, so this is the latest one.</p>` : ""}
    ${block("Weather", (b.weather || []).map(w => `<h3>${esc(w.place)}: ${esc(w.now)}</h3><p>${esc(w.later)}</p><p class="muted">${esc(w.ahead)}</p>`).join("") +
      (hours.length ? hourCards(hours) : ""))}
    ${market(b.market)}
    ${block(BUSINESS, business.map(s => story(s)).join(""))}
    ${lead ? block("Top story", story(lead, lead.section, "lead")) : ""}
    ${[...new Set(rest.map(s => s.section))].map(sec => block(sec, rest.filter(s => s.section === sec).map(s => story(s)).join(""))).join("")}
    ${block("Your teams", (b.sports?.teams || []).map(s => story(s, s.team)).join(""))}
    ${block("Around the leagues", (b.sports?.leagues || []).map(s => story(s, s.league)).join(""))}
    ${block("Overnight mail", (b.mail || []).length ? `<dl>${b.mail.map(m => `<dt>${esc(m.from)}</dt><dd>${esc(m.what)}</dd>`).join("")}</dl>` : "<p>Nothing new overnight.</p>")}</div>`;
}

// ---------- Editing ----------

const toCents = text => {
  const t = String(text).replace(/[$,\s]/g, "");
  return /^\d*\.?\d{0,2}$/.test(t) && /\d/.test(t) ? Math.round(parseFloat(t) * 100) : null;
};
const catId = v => /^\d+$/.test(v) ? +v : v || null; // one just added here has a temporary, lettered id
function options(selected, none) {
  const all = state.data.categories, opt = (c, name) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>${esc(name)}</option>`;
  return `<option value="">${none}</option>` + all.filter(c => !c.parent_id).map(g => {
    const subs = all.filter(c => c.parent_id === g.id);
    return subs.length ? `<optgroup label="${esc(g.name)}">${subs.map(s => opt(s, s.name)).join("")}${opt(g, g.name + " (general)")}</optgroup>` : opt(g, g.name);
  }).join("");
}
function sheet(title, fields, save, onsave) {
  const d = $("#sheet");
  d.innerHTML = `<form><h2>${esc(title)}</h2>${fields}<div class="ends"><button type="button" class="pill" data-do="close">Cancel</button><button class="pill solid">${save}</button></div></form>`;
  if (!d.open) d.showModal();
  $("form", d).onsubmit = e => { e.preventDefault(); attempt(async () => { const edit = onsave(e.target.elements); d.close(); if (edit && await change(edit)) toast("Saved"); }); };
  return d;
}
function add() {
  sheet("Add a charge", `<label>Amount<input name="amount" class="huge" inputmode="decimal" placeholder="0.00" autocomplete="off" required></label>
    <label>Name<input name="name" maxlength="300" autocomplete="off" required></label>
    <label>Category<select name="cat">${options(null, "Let Daybook choose")}</select></label>
    <div class="two"><label>Type<select name="sign"><option value="-1">Spent</option><option value="1">Received</option></select></label>
    <label>Date<input name="date" type="date" value="${localDay()}" max="${localDay()}" required></label></div>`, "Add", f => {
    const amount = toCents(f.amount.value), description = f.name.value.trim();
    if (!amount) throw new Problem("Type the amount as a number, like 12.50.");
    if (!description) throw new Problem("Give it a name.");
    return { op: "add", date: f.date.value, description, amount: amount * +f.sign.value, category_id: catId(f.cat.value) };
  });
  $("#sheet [name=amount]").focus();
}
function edit(b) {
  const t = state.data.transactions.find(t => String(t.id) === b.dataset.id);
  const which = { transaction: t.id, date: t.date, amount: t.amount, description: t.description };
  const d = sheet(t.description, `<p class="big">${t.amount > 0 ? "+" : ""}${usd(Math.abs(t.amount), true)}</p><p class="muted">${dayName(t.date)}, ${esc(t.account)}</p>
    <label>Category<select name="cat">${options(t.category_id, "Needs a category")}</select></label><button type="button" class="quiet over">Delete this charge</button>`, "Save",
    f => { const cat = catId(f.cat.value); return cat === t.category_id ? null : { op: "category", ...which, category_id: cat }; });
  $(".quiet", d).onclick = e => attempt(async () => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = "1"; e.target.textContent = "Tap again to delete"; return; }
    d.close(); if (await change({ op: "delete", ...which })) toast("Deleted");
  });
}
function limit(b) {
  const g = state.data.months[state.month].groups.find(g => String(g.id) === b.dataset.id);
  sheet(`${g.name} limit`, `<label>Each month<input name="amount" class="huge" inputmode="decimal" placeholder="None" autocomplete="off" value="${g.limit ? g.limit / 100 : ""}"></label>
    <p class="muted">${g.average ? `You usually spend ${usd(g.average)} a month. ` : ""}Leave it empty for no limit.</p>`, "Save", f => {
    const text = f.amount.value.trim(), cents = text ? toCents(text) : null;
    if (text && !cents) throw new Problem("Type the limit as a number, like 400.");
    return cents === (g.limit || null) ? null : { op: "limit", category_id: g.id, cents };
  });
}

function category(b) {
  const parents = state.data.categories.filter(c => !c.parent_id && c.kind === "expense");
  sheet("Add category", `<label>Name<input name="name" maxlength="60" autocomplete="off" required></label>
    <label>Where it goes<select name="parent"><option value="">On its own</option>${parents.map(c => `<option value="${c.id}" ${String(c.id) === b.dataset.id ? "selected" : ""}>Inside ${esc(c.name)}</option>`).join("")}</select></label>`, "Add", f => {
    const name = f.name.value.trim(), parent_id = catId(f.parent.value);
    if (state.old) throw new Problem("Update Daybook on your computer first, then you can add categories here.");
    if (!name) throw new Problem("Give the category a name.");
    if (state.data.categories.some(c => c.parent_id === parent_id && c.name.toLowerCase() === name.toLowerCase())) throw new Problem("You already have that one.");
    return { op: "category-add", name, parent_id };
  });
  $("#sheet [name=name]").focus();
}

function delcat(b) {
  if (state.dated) throw new Problem("Update Daybook on your computer first, then you can delete categories here.");
  deleteCategorySheet(state.data.categories.find(c => String(c.id) === b.dataset.id), state.data.categories, e => change({ op: "category-delete", ...e }));
}

function pickTxs() {
  const box = $("#txs");
  if (!box) return;
  const now = state.data.months[state.month].month, rows = state.data.transactions.filter(t => t.date.startsWith(now) && picked(t, state.data.categories, state.filter, state.query)), ids = new Set(rows.map(t => String(t.id)));
  $$("#txs > div").forEach(d => { d.hidden = !ids.has(d.dataset.id); });
  $("#total").innerHTML = rows.length ? totalLine(rows, state.filter, state.query) : `<p class="muted">${box.children.length ? "Nothing matches." : "Nothing added for this month."}</p>`;
}

// What the shared calendar and fitness screens need from this app.
const openSheet = html => { const d = $("#sheet"); d.innerHTML = html; if (!d.open) d.showModal(); return d; };
const saveEvent = (method, event, title) => change({ op: { POST: "event-add", PATCH: "event-edit", DELETE: "event-delete" }[method], name: title || event.title, event });
const show = () => draw(), calShow = () => draw(), fitShow = () => draw();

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
const ACTIONS = { rent: () => { state.noRent = !state.noRent; localStorage.setItem("noRent", state.noRent ? "1" : "0"); draw(); }, deltodo: b => change({ op: "todo-delete", todo: b.closest("li").dataset.todo }), scan, add, edit, limit, category, delcat, ...CAL_ACTIONS, ...FIT_ACTIONS, close: () => $("#sheet").close(), paste: () => connect($("#code").value), refresh: () => refresh(true),
  older: () => { state.month--; draw(); }, newer: () => { state.month++; draw(); } };
document.addEventListener("click", e => {
  const tab = e.target.closest("[data-tab]"), act = e.target.closest("[data-do]");
  if (tab) { state.tab = tab.dataset.tab; draw(); scrollTo(0, 0); tab.blur(); }
  if (act) attempt(() => ACTIONS[act.dataset.do](act));
});
document.addEventListener("input", e => {
  if (e.target.id !== "q") return;
  state.query = e.target.value;
  pickTxs();
});
document.addEventListener("change", e => {
  if (e.target.id === "f") { state.filter = e.target.value; pickTxs(); }
  const li = e.target.closest("[data-todo]");
  if (li) attempt(() => change({ op: "todo-tick", todo: li.dataset.todo, done: e.target.checked }));
});
document.addEventListener("submit", e => {
  if (e.target.id !== "addtodo") return;
  e.preventDefault();
  const text = $("#newtodo").value.trim();
  $("#newtodo").value = "";
  if (text) attempt(() => change({ op: "todo-add", text }));
});

// The tabs slide away while you read down the page, and come back as soon as you scroll up.
let lastY = 0;
addEventListener("scroll", () => {
  const y = Math.min(scrollY, document.documentElement.scrollHeight - innerHeight); // ignore the bounce at the end
  if (Math.abs(y - lastY) < 6 && y > 60) return;
  $("#tabs").classList.toggle("away", y > 60 && y > lastY);
  lastY = y;
}, { passive: true });

// Swipe down from the top of Today to refresh. Home screen apps don't get the browser's own version.
const pull = { from: null, far: 0 };
const showPull = far => { const el = $("#pull"); el.style.translate = `0 ${far}px`; el.style.opacity = Math.min(1, far / 60); el.classList.toggle("ready", far >= 60); };
addEventListener("touchstart", e => {
  pull.from = state.data && state.tab === "today" && !state.pulling && scrollY <= 0 && e.touches.length === 1 && !$("#sheet").open
    ? [e.touches[0].clientX, e.touches[0].clientY] : null;
  pull.far = 0;
}, { passive: true });
addEventListener("touchmove", e => {
  if (!pull.from) return;
  const x = e.touches[0].clientX - pull.from[0], y = e.touches[0].clientY - pull.from[1];
  if (!pull.far && (y < 0 || Math.abs(x) > Math.abs(y))) { pull.from = null; return; } // scrolling or swiping sideways
  if (e.cancelable) e.preventDefault();
  pull.far = Math.min(90, Math.max(1, y * .5));
  showPull(pull.far);
}, { passive: false });
const letGo = async () => {
  if (!pull.from) return;
  pull.from = null;
  if (pull.far < 60) return showPull(0);
  state.pulling = true;
  showPull(60); $("#pull").classList.add("busy");
  await Promise.all([refresh(true), new Promise(r => setTimeout(r, 500))]);
  $("#pull").classList.remove("busy"); showPull(0); state.pulling = false;
};
addEventListener("touchend", letGo);
addEventListener("touchcancel", () => { pull.from = null; showPull(0); });

document.addEventListener("visibilitychange", () => { if (!document.hidden && state.data && Date.now() - (state.checked || 0) > 30e3) refresh(); });
$("#sheet").addEventListener("close", () => { if (state.data) draw(); }); // anything that arrived meanwhile
addEventListener("online", () => { if (state.data) refresh(); });

(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  const [key, blob, brief, outbox] = await Promise.all(["key", "blob", "brief", "outbox"].map(store.get));
  if (!key) return setup();
  try { if (outbox) state.outbox = await unlock(key, outbox); state.copy = await unlock(key, blob); } catch { return setup("The copy on this phone couldn't be opened. Connect again to get a new one."); }
  rebuild();
  if (brief) state.brief = JSON.parse(brief);
  draw();
  refresh();
})();
