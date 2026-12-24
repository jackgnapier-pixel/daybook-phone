"use strict";
// Drawn the same way on the computer and the phone: phone/shared.js is a link to this file. Each app
// supplies openSheet, saveEvent and calShow, since it stores things in its own way.

const shift = (m, by) => {
  const [y, mo] = m.split("-").map(Number), n = y * 12 + mo - 1 + by;
  return `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, "0")}`;
};

// ---------- Weather and the market ----------

// The forecast is written early in the morning, so Today leaves out the hours that have already gone by.
function hoursAhead(hours, now = new Date()) {
  const day = now.toLocaleDateString("en-US", { weekday: "short" }), time = `${now.getHours() % 12 || 12} ${now.getHours() < 12 ? "AM" : "PM"}`;
  const at = hours.findIndex(h => h.day === day && h.time === time);
  return at < 0 ? [] : hours.slice(at);
}

const hourCards = (hours, now) => `<div class="hours" tabindex="0" role="region" aria-label="Hourly forecast">${hours.map((h, i) => `<div><small>${!i || h.day !== hours[i - 1].day ? esc(h.day) : "&nbsp;"}</small>
  ${now && !i ? "Now" : esc(h.time)}<strong>${esc(h.temp)}°</strong><small>${esc(h.cond)}</small><small>${+h.pop ? esc(h.pop) + "% rain" : ""}</small></div>`).join("")}</div>`;

// The last full trading day, as the morning edition reported it.
const YAHOO = { "S&P 500": "^GSPC", Dow: "^DJI", Nasdaq: "^IXIC" };
const market = m => !m?.indexes?.length ? "" : `<section class="market"><h2>The market on ${esc(m.day)}</h2>
  <div>${m.indexes.map(x => `<p><span class="muted">${YAHOO[x.name] ? out("https://finance.yahoo.com/quote/" + encodeURIComponent(YAHOO[x.name]) + "/", esc(x.name)) : esc(x.name)}</span><strong class="num">${esc(x.close)}</strong><span class="num ${+x.change < 0 ? "over" : "up"}">${+x.change < 0 ? "−" : "+"}${Math.abs(+x.change || 0)}%</span></p>`).join("")}</div>
  <p>${esc(m.summary)}</p><p class="muted">${out(m.url, esc(m.source))}, ${out("https://finance.yahoo.com/markets/", "live prices on Yahoo Finance")}</p></section>`;

// The market comes before the news, with the day's business stories under it.
const BUSINESS = "Business & finance";

// ---------- Calendar ----------

const DAY = 864e5, noon = d => new Date(d + "T12:00Z").getTime();
const addDays = (d, n) => new Date(noon(d) + n * DAY).toISOString().slice(0, 10);
const localDay = () => { const n = new Date(); return new Date(n - n.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const longDay = d => new Date(d + "T12:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
const clock = t => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const cal = { month: "", day: "", data: null, key: "" };

// The last day an event covers: Google ends all-day events, and ones that finish at midnight, on the day after.
const lastDay = e => {
  const d = e.end.slice(0, 10);
  return d > e.start.slice(0, 10) && (e.allDay || e.end.slice(11) === "00:00") ? addDays(d, -1) : d;
};
const eventsOn = (list, d) => list.filter(e => e.start.slice(0, 10) <= d && d <= lastDay(e))
  .sort((a, b) => b.allDay - a.allDay || a.start.localeCompare(b.start));
const eventTime = (e, d) => {
  if (e.allDay) return "All day";
  const from = e.start.slice(0, 10) === d, to = lastDay(e) === d;
  return from && to ? `${clock(e.start)} to ${clock(e.end)}` : from ? `From ${clock(e.start)}` : to ? `Until ${clock(e.end)}` : "All day";
};
const calRange = () => {
  const first = cal.month + "-01", start = addDays(first, -new Date(first + "T12:00Z").getUTCDay());
  const next = shift(cal.month, 1) + "-01", days = Math.ceil((noon(next) - noon(start)) / DAY / 7) * 7;
  return { start, end: addDays(start, days), days };
};

function calendarBody(foot) {
  const { start, days } = calRange(), list = cal.data?.events || [], today = localDay(), d = cal.data;
  return `<div class="grid cal"><div class="card"><div class="week" aria-hidden="true">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(x => `<span>${x}</span>`).join("")}</div>
      <div class="month">${Array.from({ length: days }, (_, i) => addDays(start, i)).map(x => {
        const on = eventsOn(list, x);
        return `<button data-do="calday" data-day="${x}" class="${x.slice(0, 7) === cal.month ? "" : "out"} ${x === today ? "today" : ""}" aria-pressed="${x === cal.day}" aria-label="${longDay(x)}, ${plural(on.length, "event")}">
          <b>${+x.slice(8)}</b>${on.slice(0, on.length > 3 ? 2 : 3).map(e => `<span class="ev ${e.declined ? "no" : ""}" style="--c:${esc(e.color)}">${esc(e.title)}</span>`).join("")}${on.length > 3 ? `<small>${on.length - 2} more</small>` : ""}</button>`;
      }).join("")}</div></div>
    <div class="stack"><div class="card"><header><h2>${longDay(cal.day)}</h2></header>${d ? dayList(list, cal.day) : `<p class="muted">Loading…</p>`}</div>
      ${foot}</div></div>`;
}


const dayList = (list, d) => {
  const on = eventsOn(list, d);
  return on.length ? `<div class="evs">${on.map(e => `<button data-do="event" data-id="${esc(e.id)}" data-cal="${esc(e.calendar)}" style="--c:${esc(e.color)}">
    <span class="${e.declined ? "no" : ""}">${esc(e.title)}</span><small>${eventTime(e, d)}${e.location ? `, ${esc(e.location)}` : ""}</small><i>${e.editable ? "Edit" : "Open"}</i></button>`).join("")}</div>` : `<p class="muted">Nothing planned.</p>`;
};

// What to ask before an event with guests is changed, or a repeating one is deleted.
const removal = e => `${e.guests && e.host ? `<label class="check"><input name="tell" type="checkbox" checked> Email the ${e.guests === 1 ? "guest" : `${e.guests} guests`} about this</label>` : ""}
  ${e.series && e.removable ? `<label class="f" id="which" hidden>Delete<select><option value="">Only this one</option><option value="all">Every one, past ones too</option></select></label>` : ""}`;
function wireDelete(e) {
  const d = $("#sheet"), b = $("#delevent", d);
  b.onclick = () => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = "Delete from Google too?"; const w = $("#which", d); if (w) w.hidden = false; return; }
    const box = $("[name=tell]", d), all = $("#which select", d)?.value;
    attempt(async () => {
      b.disabled = true;
      try { await saveEvent("DELETE", { id: e.id, calendar: e.calendar, etag: e.etag, ...(box ? { tell: box.checked } : {}), ...(all ? { series: e.series } : {}) }, e.title); } finally { b.disabled = false; }
      d.close(); await show();
    });
  };
}

function eventSheet(e) {
  const locked = e && !e.editable, h = String(Math.min(new Date().getHours() + 1, 22)).padStart(2, "0"), f = (d, t) => `${d}T${t}`;
  const start = e ? (e.allDay ? f(e.start, "09:00") : e.start) : f(cal.day, h + ":00");
  const end = e ? (e.allDay ? f(lastDay(e), "10:00") : e.end) : f(cal.day, String(+h + 1).padStart(2, "0") + ":00");
  if (locked) {
    return openSheet(`<h2>${esc(e.title)}</h2><p>${longDay(e.start.slice(0, 10))}${lastDay(e) !== e.start.slice(0, 10) ? ` to ${longDay(lastDay(e))}` : ""}${e.allDay ? "" : `, ${clock(e.start)} to ${clock(e.end)}`}</p>
      ${e.location ? `<p>${esc(e.location)}</p>` : ""}${e.notes ? `<p class="notes">${esc(new DOMParser().parseFromString(e.notes.replace(/<br\s*\/?>|<\/p>/gi, "\n"), "text/html").body.textContent)}</p>` : ""}
      <p class="muted">${esc(e.calendarName)}. ${e.guests ? "Someone else set this up, so only they can change it." : "This one can only be edited in Google."}${e.removable && !e.host ? " You can take it off your own calendar, and they may see that you declined." : ""}</p>
      ${removal(e)}<footer>${e.removable ? `<button type="button" class="link" id="delevent">Delete</button>` : ""}${out(e.link, "Open in Google", "link")}<button type="button" class="pill solid" data-do="close">Close</button></footer>`);
    if (e.removable) wireDelete(e);
    return;
  }
  const cals = cal.data?.calendars || [];
  const d = openSheet(`<form><h2>${e ? "Edit event" : "Add event"}</h2>${e?.repeats ? `<p class="muted">This event repeats. Changes you save here affect only this one.</p>` : ""}<div class="fields two">
    <label class="f wide">Name<input name="title" required maxlength="500" value="${esc(e?.title)}"></label>
    <label class="check wide"><input name="allDay" type="checkbox" ${e?.allDay ? "checked" : ""}> All day</label>
    <label class="f">Starts<input name="d1" type="date" required value="${start.slice(0, 10)}"></label><label class="f t">Time<input name="t1" type="time" required value="${start.slice(11)}"></label>
    <label class="f">Ends<input name="d2" type="date" required value="${(e?.allDay ? lastDay(e) : end).slice(0, 10)}"></label><label class="f t">Time<input name="t2" type="time" required value="${end.slice(11)}"></label>
    ${!e && cals.length > 1 ? `<label class="f wide">Calendar<select name="calendar">${cals.map(c => `<option value="${esc(c.id)}" ${c.primary ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>` : ""}
    <label class="f wide">Place<input name="location" value="${esc(e?.location)}"></label>
    <label class="f wide">Notes<textarea name="notes" rows="3">${esc(e?.notes)}</textarea></label></div>
    ${e ? removal(e) : ""}
    <footer>${e ? `<button type="button" class="link" id="delevent">Delete</button>` : ""}<button type="button" class="pill" data-do="close">Cancel</button><button class="pill solid">${e ? "Save" : "Add"}</button></footer></form>`);
  const form = $("form", d), el = form.elements;
  const read = () => ({ title: el.title.value.trim(), location: el.location.value.trim(), notes: el.notes.value.trim(),
    when: { allDay: el.allDay.checked, tz: zone, ...(el.allDay.checked ? { start: el.d1.value, end: el.d2.value } : { start: f(el.d1.value, el.t1.value), end: f(el.d2.value, el.t2.value) }) } });
  const times = () => $$(".t", d).forEach(x => { x.hidden = el.allDay.checked; $("input", x).disabled = el.allDay.checked; });
  let gap = noon(el.d2.value) - noon(el.d1.value);
  el.d1.addEventListener("change", () => { if (el.d1.value) el.d2.value = addDays(el.d1.value, gap / DAY); });
  el.d2.addEventListener("change", () => { if (el.d1.value && el.d2.value) gap = Math.max(0, noon(el.d2.value) - noon(el.d1.value)); });
  el.allDay.onchange = times; times();
  const before = read();
  const send = async (b, method, body) => {
    b.disabled = true;
    try { await saveEvent(method, body, e?.title); } finally { b.disabled = false; }
    d.close(); await show();
  };
  form.onsubmit = ev => { ev.preventDefault(); attempt(async () => {
    const now = read(), b = $("footer .solid", d);
    if (!e) { cal.day = el.d1.value; cal.month = cal.day.slice(0, 7); return send(b, "POST", { ...now, calendar: el.calendar?.value || cals.find(c => c.primary)?.id }); }
    const changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
    if (!Object.keys(changed).length) return d.close();
    return send(b, "PATCH", { ...changed, id: e.id, calendar: e.calendar, etag: e.etag, ...(el.tell ? { tell: el.tell.checked } : {}) });
  }); };
  if (e) wireDelete(e);
  if (!e) el.title.focus();
}

const CAL_ACTIONS = {
  calmove: b => { cal.month = shift(cal.month, +b.dataset.by); cal.day = cal.month === localDay().slice(0, 7) ? localDay() : cal.month + "-01"; return calShow(); },
  caltoday: () => { cal.day = localDay(); cal.month = cal.day.slice(0, 7); return calShow(); },
  calday: b => { cal.day = b.dataset.day; const moved = cal.day.slice(0, 7) !== cal.month; cal.month = cal.day.slice(0, 7); return calShow(!moved); },
  newevent: () => eventSheet(),
  event: b => eventSheet([...(cal.data?.events || []), ...(cal.near || [])].find(e => e.id === b.dataset.id && e.calendar === b.dataset.cal)),
};

// Today's events, for the Today page.
function yourDay(events, leave, link, error) {
  const today = localDay(), on = eventsOn(events, today).filter(e => !e.declined);
  cal.near = events;
  return `<header><h2>Your day</h2>${link}</header>${leave ? `<p>${esc(leave)}</p>` : ""}
    ${dayList(on, today)}${error ? `<p class="muted">${esc(error)}</p>` : ""}`;
}

// ---------- Fitness ----------

// key, name, unit, which way is better (0: neither), how far from usual counts, decimals
const METRICS = [["sleep", "Sleep score", "", 1, .05, 0], ["hrv", "Overnight HRV", "ms", 1, .05, 0], ["rhr", "Resting heart rate", "bpm", -1, .05, 0],
  ["stress", "Average stress", "", -1, .05, 0], ["battery", "Peak Body Battery", "", 1, .05, 0], ["steps", "Steps", "", 1, .05, 0],
  ["vo2", "VO2 max", "", 1, .01, 1], ["load", "Training load", "", 0, .05, 0]];
const SPANS = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "1 year"]];
const fit = { metric: "sleep", span: 30, days: [] };
const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
const median = list => { const s = [...list].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : null; };
const shown = (v, places) => v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
const hm = m => `${Math.floor(m / 60)}h ${Math.round(m) % 60}m`;
const ago = d => d === localDay() ? "Today" : d === addDays(localDay(), -1) ? "Yesterday" : new Date(d + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

function reading([key, name, unit, good, close, places], days) {
  const at = days.findLast(d => d[key] != null);
  if (!at) return null;
  const from = addDays(at.date, -30), usual = mean(days.filter(d => d.date >= from && d.date < at.date && d[key] != null).map(d => d[key]));
  const off = usual ? at[key] / usual - 1 : 0, going = key === "steps" && at.date === localDay();
  const range = key === "load" && at.load_lo != null && at.load_hi != null;
  const note = going ? "Day still in progress" : range ? `${at.load < at.load_lo ? "Below" : at.load > at.load_hi ? "Above" : "In"} Garmin's range, ${shown(at.load_lo, 0)} to ${shown(at.load_hi, 0)}`
    : usual === null ? "" : Math.abs(off) <= close ? "About usual" : `${off > 0 ? "Higher" : "Lower"} than usual`;
  const tone = going || range || !good || usual === null || Math.abs(off) <= close ? "" : off * good > 0 ? "up" : "over";
  return { key, name, unit, places, date: at.date, value: at[key], usual, note, tone };
}

// A simple rule on last night's numbers, each against your last four weeks. Not Garmin's Training Readiness.
function pushOrRest(days) {
  const seen = days.filter(d => d.asleep != null).slice(-28), t = seen.at(-1);
  if (!t || t.date < addDays(localDay(), -1)) return null;
  const past = seen.slice(0, -1), usual = k => { const m = median(past.map(d => d[k]).filter(v => v != null)); return m === null ? null : Math.round(m); };
  const grade = (good, low) => good ? "Good" : low ? "Low" : "Okay", hrv = usual("hrv"), rhr = usual("rhr"), wake = usual("wake");
  const list = [
    t.hrv != null && hrv !== null && ["HRV", `${t.hrv} ms`, `usually ${hrv}`, grade(t.hrv >= .9 * hrv, t.hrv < .75 * hrv)],
    t.rhr != null && rhr !== null && ["Resting heart rate", `${t.rhr} bpm`, `usually ${rhr}`, grade(t.rhr <= rhr + 2, t.rhr > rhr + 5)],
    t.need && ["Sleep", hm(t.asleep), `needed ${hm(t.need)}`, grade(t.asleep >= .9 * t.need, t.asleep < .75 * t.need)],
    t.wake != null && wake !== null && ["Body Battery on waking", `${t.wake}`, `usually ${wake}`, grade(t.wake >= 70, t.wake < 40)],
  ].filter(Boolean);
  if (list.length < 3) return null;
  const low = list.some(s => s[3] === "Low"), share = list.reduce((s, x) => s + { Good: 2, Okay: 1, Low: 0 }[x[3]], 0) / (2 * list.length);
  return { date: t.date, list, verdict: share >= .75 && !low ? "Push" : share < .4 ? "Rest" : "Go easy" };
}
const ADVICE = { Push: "You're recovered. A good day for a hard session.", "Go easy": "Mixed signals. Keep it light: a walk, or an easy lift.", Rest: "Your body is still catching up. Rest, and get to bed early." };

function fitnessBody(f, foot) {
  const days = fit.days = f.days, cards = METRICS.map(m => reading(m, days)).filter(Boolean), call = pushOrRest(days);
  if (!cards.length) return `<div class="card empty"><h2>No numbers yet</h2><p>They show up here after your watch syncs with Garmin.</p></div>${foot}`;
  if (!cards.some(c => c.key === fit.metric)) fit.metric = cards[0].key;
  const now = cards.find(c => c.key === fit.metric), night = days.findLast(d => d.asleep != null);
  const monday = d => addDays(d, -((new Date(d + "T12:00Z").getUTCDay() + 6) % 7)), week = monday(localDay());
  const weeks = Array.from({ length: 6 }, (_, i) => addDays(week, (i - 5) * 7)).map(w => ({ w, n: f.workouts.filter(x => monday(x.date) === w) })).map(x => ({ ...x, min: x.n.reduce((s, a) => s + a.minutes, 0) }));
  const most = Math.max(1, ...weeks.map(x => x.min));
  return `<div class="fit">
    ${call ? `<div class="card call"><div><p class="muted">Push or rest?</p><p class="big">${call.verdict}</p><p>${ADVICE[call.verdict]}</p></div>
      <div class="list">${call.list.map(([n, v, u, g]) => `<div><span>${n}<small>${v}, ${u}</small></span><span class="grade ${g}">${g}</span></div>`).join("")}</div></div>` : ""}
    <div class="metrics" role="group" aria-label="Pick a number to graph">${cards.map(c => `<button class="card" data-do="fitmetric" data-key="${c.key}" aria-pressed="${c.key === fit.metric}"><span>${c.name}</span>
      <strong class="num">${shown(c.value, c.places)}${c.unit ? ` <small>${c.unit}</small>` : ""}</strong><small>${ago(c.date)}${c.usual === null ? "" : `, usually ${shown(c.usual, c.places)}`}</small><small class="${c.tone}">${c.note}</small></button>`).join("")}</div>
    <div class="card trend"><header><h2>${now.name}</h2><div class="spans" role="group" aria-label="How far back">${SPANS.map(([n, t]) => `<button data-do="fitspan" data-n="${n}" aria-pressed="${n === fit.span}">${t}</button>`).join("")}</div></header>
      <div id="trend"></div></div>
    <div class="pair">${night ? `<div class="card"><header><h2>Sleep</h2><span class="muted">${ago(night.date)}</span></header><div class="list">
        ${[["Asleep", night.asleep], ["Needed", night.need], ["Deep", night.deep], ["REM", night.rem], ["Light", night.light]].filter(x => x[1] != null).map(([n, v]) => `<div><span>${n}</span><span class="num">${hm(v)}</span></div>`).join("")}</div></div>` : ""}
      <div class="card"><header><h2>Workout minutes by week</h2></header><div class="bars">${weeks.map((x, i) => `<div><span class="num">${x.min || ""}</span><i style="height:${x.min / most * 120}px"></i><small>${i === 5 ? "This week" : ago(x.w)}</small></div>`).join("")}</div></div></div>
    <div class="card"><header><h2>Latest workouts</h2></header>${f.workouts.length ? `<div class="list">${f.workouts.slice(0, 8).map(w => `<div><span>${esc(w.name)}<small>${ago(w.date)}, ${esc(w.kind)}${w.miles ? `, ${shown(w.miles, 1)} mi` : ""}</small></span>
      <span class="num">${w.minutes} min${w.hr ? `<small>${Math.round(w.hr)} bpm average</small>` : ""}</span></div>`).join("")}</div>` : `<p class="muted">No workouts in the last 60 days.</p>`}</div>
    ${foot}</div>`;
}

function drawTrend() {
  const el = $("#trend");
  if (!el) return;
  const [, name, unit, , , places] = METRICS.find(m => m[0] === fit.metric), end = localDay(), start = addDays(end, 1 - fit.span);
  const all = fit.days.filter(d => d.date >= start && d[fit.metric] != null && !(fit.metric === "steps" && d.date === end)).map(d => ({ date: d.date, v: d[fit.metric], x: (noon(d.date) - noon(start)) / DAY }));
  if (all.length < 2) { el.innerHTML = `<p class="muted">Not enough days yet for this graph.</p>`; return; }
  const W = Math.max(260, el.clientWidth), H = 200, L = 46, R = 10, T = 12, B = 26, avg = mean(all.map(p => p.v));
  let lo = Math.min(...all.map(p => p.v)), hi = Math.max(...all.map(p => p.v));
  const raw = (hi - lo || Math.max(1, hi * .1)) / 3, unit10 = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(n => n * unit10).find(s => s >= raw);
  lo = Math.max(0, Math.floor(lo / step) * step); hi = Math.max(lo + step, Math.ceil(hi / step) * step);
  const x = d => L + d / Math.max(1, fit.span - 1) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const ticks = []; for (let v = lo; v <= hi + step / 1e3; v += step) ticks.push(v);
  const path = all.map((p, i) => `${i && p.x - all[i - 1].x <= 3 ? "L" : "M"}${x(p.x).toFixed(1)} ${y(p.v).toFixed(1)}`).join("");
  const label = d => new Date(d + "T12:00").toLocaleDateString("en-US", fit.span > 90 ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" });
  const mid = Math.floor((fit.span - 1) / 2), one = step < 1 ? 1 : 0;
  el.innerHTML = `<p class="muted">Average ${shown(avg, places)}${unit ? " " + unit : ""} over ${plural(all.length, "day")}<span class="dash"></span></p>
    <div class="plot"><svg width="${W}" height="${H}" role="img" aria-label="${esc(name)}, ${label(start)} to ${label(end)}. Average ${shown(avg, places)}, from ${shown(Math.min(...all.map(p => p.v)), places)} to ${shown(Math.max(...all.map(p => p.v)), places)}.">
      ${ticks.map(v => `<line class="rule" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v)}" dy=".32em" text-anchor="end">${shown(v, one)}</text>`).join("")}
      <line class="avg" x1="${L}" x2="${W - R}" y1="${y(avg)}" y2="${y(avg)}"/><path d="${path}"/>${fit.span <= 30 ? all.map(p => `<circle cx="${x(p.x)}" cy="${y(p.v)}" r="${fit.span < 30 ? 4 : 2.5}"/>`).join("") : ""}
      <text x="${L}" y="${H - 4}">${label(start)}</text><text x="${x(mid)}" y="${H - 4}" text-anchor="middle">${label(addDays(start, mid))}</text><text x="${W - R}" y="${H - 4}" text-anchor="end">${label(end)}</text>
      <g class="spot" hidden><line y1="${T}" y2="${H - B}"/><circle r="5"/></g></svg><div class="tip" hidden></div></div>`;
  const plot = $(".plot", el), spot = $(".spot", el), tip = $(".tip", el);
  const move = e => {
    const at = (e.clientX - plot.getBoundingClientRect().left - L) / (W - L - R) * (fit.span - 1), p = all.reduce((a, b) => Math.abs(b.x - at) < Math.abs(a.x - at) ? b : a);
    spot.removeAttribute("hidden"); tip.hidden = false;
    $("line", spot).setAttribute("x1", x(p.x)); $("line", spot).setAttribute("x2", x(p.x)); $("circle", spot).setAttribute("cx", x(p.x)); $("circle", spot).setAttribute("cy", y(p.v));
    tip.textContent = `${ago(p.date)}: ${shown(p.v, places)}${unit ? " " + unit : ""}`;
    tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, x(p.x) - tip.offsetWidth / 2)) + "px";
  };
  plot.onpointermove = plot.onpointerdown = move;
  plot.onpointerleave = () => { spot.setAttribute("hidden", ""); tip.hidden = true; };
}
addEventListener("resize", () => { if (document.getElementById("trend")) drawTrend(); });
const FIT_ACTIONS = {
  fitmetric: b => { fit.metric = b.dataset.key; fitShow(); $(`[data-key="${fit.metric}"]`)?.focus({ preventScroll: true }); },
  fitspan: b => { fit.span = +b.dataset.n; $$(".spans button").forEach(x => x.setAttribute("aria-pressed", x === b)); drawTrend(); },
};

// ---------- Deleting a category ----------

// send({ category_id, name, move_to }) does the deleting. An empty move_to leaves the charges without a category.
function deleteCategorySheet(c, cats, send) {
  const lines = cats.filter(x => x.parent_id === c.id), left = cats.filter(x => x.kind === "expense" && x.id !== c.id && x.parent_id !== c.id);
  const choice = x => `<option value="${esc(x.id)}" ${x.id === c.parent_id ? "selected" : ""}>${esc(x.name)}</option>`;
  const d = openSheet(`<form><h2>Delete ${esc(c.name)}?</h2>
    <p>${lines.length ? `${lines.length === 1 ? "The subcategory" : `All ${lines.length} subcategories`} inside it will go too. ` : ""}Your charges are kept, from every month.</p>
    <div class="fields"><label class="f">Move its charges to<select name="to"><option value="">Needs a category</option>
      ${left.filter(x => !x.parent_id).map(g => choice(g) + (left.some(x => x.parent_id === g.id) ? `<optgroup label="Inside ${esc(g.name)}">${left.filter(x => x.parent_id === g.id).map(choice).join("")}</optgroup>` : "")).join("")}</select></label></div>
    <footer><button type="button" class="pill" data-do="close">Cancel</button><button class="pill solid">Delete</button></footer></form>`);
  $("form", d).onsubmit = ev => { ev.preventDefault(); attempt(async () => {
    const b = $("footer .solid", d), to = ev.target.elements.to.value;
    b.disabled = true;
    try { await send({ category_id: c.id, name: c.name, move_to: left.find(x => String(x.id) === to)?.id ?? null }); } finally { b.disabled = false; }
    d.close();
  }); };
}

// ---------- Budget ----------

const highFirst = list => [...list].sort((a, b) => b.spent - a.spent);

// One switch for both places that offer it, so the two always agree.
const rentButton = (m, off) => m.rent || m.trend.some(t => t.rent) ? `<button class="link" data-do="rent">${off ? "Include rent" : "Exclude rent"}</button>` : "";
const withoutRent = (m, off) => off ? { ...m, spent: m.spent - (m.rent || 0), compare: m.compare == null ? m.compare : m.compare - (m.compare_rent || 0),
  trend: m.trend.map(t => ({ ...t, spent: t.spent - (t.rent || 0) })) } : m;

// Searching and filtering a month's transactions. The filter is "", "review", or a category's number.
const picked = (t, cats, filter, query) => (!filter || (filter === "review" ? t.category_id === null
    : String(t.category_id) === filter || String(cats.find(c => c.id === t.category_id)?.parent_id) === filter))
  && t.description.toLowerCase().includes(query.trim().toLowerCase());
const filterOptions = (cats, filter, review) => {
  const one = c => `<option value="${esc(c.id)}" ${filter === String(c.id) ? "selected" : ""}>${esc(c.name)}</option>`;
  return `<option value="">All categories</option>${review || filter === "review" ? `<option value="review" ${filter === "review" ? "selected" : ""}>Needs a category (${review})</option>` : ""}` +
    cats.filter(c => !c.parent_id).map(g => { const subs = cats.filter(c => c.parent_id === g.id); return one(g) + (subs.length ? `<optgroup label="Inside ${esc(g.name)}">${subs.map(one).join("")}</optgroup>` : ""); }).join("");
};
function totalLine(rows, filter, query) {
  if (!filter && !query.trim()) return "";
  const sum = rows.reduce((s, t) => s + t.amount, 0), money = n => (Math.abs(n) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const back = rows.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0), mixed = back && rows.some(t => t.amount < 0);
  return `<p class="total" role="status"><span>${plural(rows.length, "transaction")}${mixed ? `, after ${money(back)} coming in` : ""}</span><strong class="num">${sum > 0 ? "+" : ""}${money(sum)}</strong></p>`;
}
