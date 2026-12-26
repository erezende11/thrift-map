// The page. Its data arrives encrypted (data.json) and opens with the passcode. What you do here stays on the device (localStorage "tm.*").
// After changing this file or route.js, raise both ?v= numbers (here and in index.html) or phones mix old and new files for 10 minutes.
import { DWELL, DRIVE_FACTOR, MAX_STOPS, windowOn, usualHours, likelyWindow, holiday, bestOrder, detours, cost, crowMinutes, mapsPoint, mapsLinks, packRoute, unpackRoute, hhmm, AREA, streetAndZip, fromOsm, fromPhoton } from "./route.js?v=7";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = {
  get(k, d = null) { try { return JSON.parse(localStorage.getItem("tm." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("tm." + k, JSON.stringify(v)); } catch {} },
};
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => ymd(new Date());
const plus = (date, n) => { const d = new Date(date + "T12:00"); d.setDate(d.getDate() + n); return ymd(d); };
const wd = (date, style = "short") => new Date(date + "T12:00").toLocaleDateString("en-US", { weekday: style });
const md = (date) => `${+date.slice(5, 7)}/${+date.slice(8)}`;
const nice = (date) => (date === today() ? "today" : `${wd(date, "long")} ${md(date)}`);
const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
// After 3 PM you're planning tomorrow.
const firstDay = () => (new Date().getHours() >= 15 ? plus(today(), 1) : today());

const KINDS = {
  thrift: { label: "Thrift", one: "Thrift store", color: "#1f6f8b" },
  golf: { label: "Golf shops", one: "Golf shop", color: "#0a7d55" },
  bin: { label: "Bins & antiques", one: "Bins & antiques", color: "#a8551b" },
  pawn: { label: "Pawn", one: "Pawn shop", color: "#6b5b45" },
  sale: { label: "Sales", one: "Sale", color: "#d6127e" },
};
const kindOf = (p) => (p.kind === "antique" ? "bin" : p.kind);
const title = (p) => p.name || p.title;
const LOGGED = { golf: "golf there", bought: "bought golf", nothing: "no golf" };
const HERE = "@here", NEW = "@new";
const touch = matchMedia("(pointer: coarse)").matches, canHover = matchMedia("(hover: hover)").matches;

let data, places = [], byId = new Map(), day, route = null, log = store.get("log", []);
let map, pins, numbers, line, ring, popup, openId = null, onMap = [];
const shown = { thrift: true, golf: true, bin: true, pawn: true, sale: true, ...store.get("shown") };
// way: this is "Stops on my way", from where you are now, instead of a planned trip
const trip = { stops: store.get("selected", []), first: null, last: null, mins: {}, way: false, ...store.get("trip") };

// ---------- the lock ----------
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFrom(code, box) {
  const words = code.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); // refresh.py does the same
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(words), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(box.salt), iterations: box.iter }, base, 256));
}
async function decrypt(box, raw) {
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv) }, key, bytes(box.ct));
  return new Response(box.gz ? new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip")) : plain).json();
}
async function unlock() {
  let box;
  try {
    const r = await fetch("data.json", { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    box = await r.json();
  } catch {
    $("lock").hidden = false;
    $("lockMsg").textContent = "Couldn't load the map. Check your connection, then reload.";
    return;
  }
  const saved = store.get("key");
  const known = saved?.salt === box.salt && (await decrypt(box, bytes(saved.key)).catch(() => null));
  if (known) return begin(known);
  $("lock").hidden = false;
  $("code").focus();
  $("peek").addEventListener("change", (e) => { $("code").type = e.target.checked ? "text" : "password"; });
  $("lock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const go = $("lock").querySelector(".go");
    if (go.disabled) return; // a second tap would open the map twice
    go.disabled = true;
    $("lockMsg").textContent = "Checking…";
    const raw = await keyFrom($("code").value, box), opened = await decrypt(box, raw).catch(() => null);
    go.disabled = false;
    if (!opened) { $("lockMsg").textContent = "That passcode didn't work. Check the spelling and try again."; return; }
    store.set("key", { salt: box.salt, key: btoa(String.fromCharCode(...raw)) });
    $("lock").hidden = true;
    begin(opened);
  });
}

// ---------- what we know about a place ----------
const has = (p, tag) => (p.tags || []).includes(tag);
const isNew = (p) => !!p.first && new Date(data.sales.updated) - new Date(p.first) < 864e5;
const city = (p) => { const a = p.addr.split(","); return (/\bFL\b/.test(a.at(-1)) ? a.at(-2) : a.at(-1))?.trim() ?? ""; };
const dwell = (p) => trip.mins[p.id] ?? (p.kind === "sale" ? +$("dwSale").value || 20 : ["thrift", "bin"].includes(kindOf(p)) ? +$("dwStore").value || 30 : DWELL[p.kind] ?? 15);

const span = (w) => `${hhmm(w[0])} to ${hhmm(w[1])}`;
function hoursText(p, date = day) {
  const w = windowOn(p, date), hol = holiday(date), n = nowMin();
  const live = date !== today() || !Array.isArray(w) || n < w[0] ? "" : n < w[1] ? ", open now" : ", closed now";
  if (p.kind === "sale") {
    if (w === "closed") return "Not on this day";
    if (has(p, "hours not listed")) return "Hours not listed";
    return (has(p, "end time not listed") ? `From ${hhmm(w[0])}` : span(w)) + live;
  }
  if (w === "closed") return p.special?.[date] === "" ? `Closed for ${hol}` : `Closed ${wd(date, "long")}s`;
  if (w) return span(w) + (hol ? ` for ${hol}` : "") + live;
  const usual = usualHours(p, date);
  if (!hol) return "Hours not verified, call first";
  return `${hol} hours not posted${usual ? `, normally ${span(usual)}` : ""}. Call first`;
}

// Your notes hold the visits through record.through; anything later comes from this device's log.
const localDay = (v) => ymd(new Date(v.at));
function visits(id) {
  const noted = (data.record.stores[id] ?? []).map((v) => ({ day: v.slice(0, 10), golf: v.endsWith("+") }));
  return noted.concat(log.filter((v) => v.id === id && localDay(v) > data.record.through).map((v) => ({ day: localDay(v), golf: v.what !== "nothing" })));
}
const recent = (id) => visits(id).some((v) => v.day > plus(today(), -7));
const loggedToday = (id) => log.findLast((v) => v.id === id && localDay(v) === today());
function recordText(id) {
  const all = visits(id), golf = all.filter((v) => v.golf);
  if (!all.length) return "";
  const last = md(all.at(-1).day);
  if (!golf.length) return `No golf on ${plural(all.length, "visit")}, last ${last}`;
  const found = md(golf.at(-1).day);
  return `Golf on ${golf.length} of ${plural(all.length, "visit")}, ` + (found === last ? `last ${last}` : `last found ${found}, last visit ${last}`);
}

const runs = (d) => { const say = (x) => `${wd(x)} ${md(x)}`; return d.length > 3 && d.at(-1) === plus(d[0], d.length - 1) ? `${say(d[0])} to ${say(d.at(-1))}` : d.map(say).join(", "); };
function cardHtml(p) {
  if (p.kind === "start") return `<h3>${esc(p.name)}</h3><p class="small">${p.until ? `Temporary start point, clears after ${wd(p.until)} ${md(p.until)}` : "Start point"}</p>
    <p class="small">${esc(p.addr)}</p>${p.loose ? `<p class="small wait">${ROUGH}</p>` : ""}`;
  const sale = p.kind === "sale", rec = recordText(p.id);
  const what = [sale ? `${p.type[0].toUpperCase()}${p.type.slice(1)} sale` : KINDS[kindOf(p)].one, city(p), p.rating && `${p.rating} stars (${p.reviews.toLocaleString("en-US")})`];
  return `<h3>${esc(title(p))}${isNew(p) ? " <mark>NEW</mark>" : ""}</h3>
    <p class="small">${what.filter(Boolean).map(esc).join(", ")}</p>
    <p><b>${esc(wd(day))} ${md(day)}:</b> ${esc(hoursText(p))}</p>
    ${sale ? `<p>${p.score === 3 ? '<mark class="golf">GOLF</mark> ' : `<b>Score ${p.score} of 3:</b> `}${esc(p.why)}</p>` : ""}
    ${p.text ? `<p class="quote">"${esc(p.text)}"</p>` : ""}
    ${sale && p.days.length > 1 ? `<p class="small">Runs ${runs(p.days.map((d) => d.date))}</p>` : ""}
    ${rec ? `<p class="${/^No/.test(rec) ? "small" : "good"}">${esc(rec)}</p>` : ""}
    ${p.note ? `<p>${esc(p.note)}</p>` : ""}
    <p class="small">${esc(p.addr)}</p>
    ${p.tags?.length ? `<p class="small wait">${esc(p.tags.join(", "))}</p>` : ""}`;
}
const btn = (act, id, text, cls = "sm", more = "") => `<button type="button" class="${cls}" data-act="${act}" data-id="${esc(id)}" ${more}>${text}</button>`;
const out = (url, text) => (/^(https:|tel:)/.test(url || "") ? `<a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text}</a>` : "");
const addBtn = (p) => btn("toggle", p.id, trip.stops.includes(p.id) ? "Remove" : "Add", "sm", `aria-label="${trip.stops.includes(p.id) ? "Remove" : "Add"} ${esc(title(p))}"`);
function logBtns(p) {
  const v = loggedToday(p.id);
  return v ? `<span class="small good">Logged today: ${LOGGED[v.what]}</span>${btn("unlog", p.id, "Undo", "link small")}`
    : btn("log", p.id, "Golf there", "sm", 'data-what="golf"') + btn("log", p.id, "Bought golf", "sm", 'data-what="bought"') + btn("log", p.id, "No golf", "sm", 'data-what="nothing"');
}
const ROUGH = "The map only knows the street or area, so the pin and drive times are rough. Google Maps gets the address above.";
const endBtn = (k, p, text) => btn(k, p.name, text, "sm", `aria-pressed="${$(k).value === p.name}"`);
const startHtml = (p) => `<div class="pop">${cardHtml(p)}
  <div class="acts">${endBtn("from", p, "Start here")}${endBtn("to", p, "End here")}${touch ? btn("way", p.name, "Stops on the way") : ""}</div>
  ${p.id.startsWith("my-") ? `<div class="acts">${p.until ? btn("keep", p.id, "Keep it") : ""}${btn("drop", p.id, "Remove")}</div>` : ""}</div>`;
const popupHtml = (p) => p.kind === "start" ? startHtml(p) : `<div class="pop">${cardHtml(p)}
  <div class="acts">${btn("toggle", p.id, trip.stops.includes(p.id) ? "Remove from route" : "Add to route", "sm go")}${out(p.url, "Listing")}
  ${out("https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(p.kind === "sale" ? mapsPoint(p) : `${p.name}, ${p.addr}`), "Google Maps")}${p.phone ? out("tel:" + p.phone.replace(/\D/g, ""), "Call") : ""}</div>
  <div class="acts">${logBtns(p)}</div></div>`;

// ---------- hover card ----------
function showTip(p, x, y, also = [], beside = false) {
  const tip = $("tip");
  tip.innerHTML = cardHtml(p) + (also.length ? `<p class="small"><b>Also here:</b> ${also.slice(0, 4).map((q) => esc(title(q))).join(", ")}${also.length > 4 ? ` and ${also.length - 4} more` : ""}. Click to choose.</p>` : "");
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, beside || x + 18 + r.width > innerWidth - 8 ? x - 18 - r.width : x + 18) + "px";
  tip.style.top = Math.max(8, Math.min(y - 24, innerHeight - r.height - 8)) + "px";
  ring.setLatLng([p.lat, p.lng]).addTo(map);
}
function hideTip() { $("tip").hidden = true; ring?.remove(); if (map) map.getContainer().style.cursor = ""; }

// ---------- map ----------
function makeMap() {
  map = L.map("map", { zoomControl: !touch }).setView([data.places[0].lat, data.places[0].lng], 10); // phones pinch, and the buttons would cover the info box
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  pins = L.layerGroup().addTo(map);
  numbers = L.layerGroup().addTo(map);
  ring = L.circleMarker([0, 0], { radius: 16, color: "#d6127e", weight: 3, fill: false, interactive: false });
  popup = L.popup({ minWidth: 230, maxWidth: 300 });
  map.on("click", (e) => pick(e.containerPoint));
  map.on("popupclose", () => (openId = null));
  if (!canHover) return;
  map.on("mousemove", (e) => {
    const [p, ...also] = e.originalEvent.target.closest(".leaflet-popup, .leaflet-control") ? [] : near(e.containerPoint, 13, 4);
    if (!p || p.id === openId) return hideTip();
    const box = map.getContainer().getBoundingClientRect(), at = map.latLngToContainerPoint([p.lat, p.lng]);
    showTip(p, box.left + at.x, box.top + at.y, also);
    map.getContainer().style.cursor = "pointer";
  });
  map.on("mouseout movestart", hideTip);
}
// Pins within reach of the pointer, nearest first, dropping any clearly farther than the nearest.
function near(pt, reach, slack) {
  const hits = onMap.map((p) => ({ p, d: pt.distanceTo(map.latLngToContainerPoint([p.lat, p.lng])) })).filter((h) => h.d <= reach).sort((a, b) => a.d - b.d);
  return hits.filter((h) => h.d <= hits[0].d + slack).map((h) => h.p);
}
function pick(pt) {
  const hits = touch ? near(pt, 28, 12) : near(pt, 13, 4);
  if (hits.length < 2) return hits[0] && openPlace(hits[0]);
  hideTip();
  popup.setLatLng([hits[0].lat, hits[0].lng]).setContent(`<div class="pop"><h3>${hits.length} places here</h3>${hits.slice(0, 8).map((p) => btn("open", p.id, esc(title(p)))).join("")}${hits.length > 8 ? '<p class="small">Zoom in to see the rest.</p>' : ""}</div>`).openOn(map);
}
function openPlace(p) {
  hideTip();
  if (innerWidth < 900) document.querySelector("main").scrollTo({ top: 0 });
  if (!map.getBounds().pad(-0.1).contains([p.lat, p.lng])) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 12), { animate: false });
  popup.options.maxHeight = map.getSize().y - 60;
  popup.setLatLng([p.lat, p.lng]).setContent(popupHtml(p)).openOn(map);
  openId = p.id;
}

function visible(p, date = day) {
  if (trip.stops.includes(p.id)) return true;
  const k = kindOf(p), w = windowOn(p, date);
  if (!shown[k]) return false;
  if (k === "sale") return w !== "closed" && (!$("onlyGood").checked || p.score >= 2);
  if (k === "pawn" && new Date(date + "T12:00").getDay() === 0) return false; // no pawn shops on Sundays
  return w !== "closed" || $("showClosed").checked;
}
function draw() {
  pins.clearLayers();
  onMap = places.filter((p) => p.lat != null && visible(p));
  for (const p of onMap) {
    const w = windowOn(p, day), picked = trip.stops.includes(p.id), golf = visits(p.id).some((v) => v.golf);
    const iffy = unsure(p, day);
    L.circleMarker([p.lat, p.lng], {
      interactive: false, radius: p.kind === "sale" ? 7 + 2 * p.score : 7,
      color: picked ? "#000" : golf ? "#e0a800" : iffy ? KINDS[kindOf(p)].color : "#fff",
      weight: picked || golf ? 3 : iffy ? 2 : 1.5, dashArray: iffy && !picked && !golf ? "3 3" : null,
      fillColor: KINDS[kindOf(p)].color, fillOpacity: w === "closed" ? 0.2 : recent(p.id) ? 0.4 : iffy ? 0.6 : 0.95,
    }).addTo(pins);
  }
  // Your own start points: same size and hover card as the stops, yellow, drawn on top.
  const starts = allPlaces().filter((p) => p.lat != null);
  for (const p of starts) L.circleMarker([p.lat, p.lng], { interactive: false, radius: 7, color: "#13242e", weight: 2, fillColor: "#ffd23f", fillOpacity: 1 }).addTo(pins);
  onMap.push(...starts);
  drawSales(); drawStops(); drawLog();
}

// ---------- days and sales ----------
const salesOn = (date) => places.filter((p) => p.kind === "sale" && p.days.some((d) => d.date === date));
function drawDays() {
  $("days").innerHTML = Array.from({ length: 10 }, (_, i) => plus(today(), i)).map((d) => {
    const on = salesOn(d), golf = on.filter((p) => p.score === 3).length;
    return `<button type="button" data-act="day" data-id="${d}">${d === today() ? "Today" : `${wd(d)} ${+d.slice(8)}`}<span class="${golf ? "g" : ""}">${golf ? `${golf} golf of ` : ""}${plural(on.length, "sale")}</span></button>`;
  }).join("") + `<label>Another day <input type="date" id="other"></label>`;
  $("other").addEventListener("change", (e) => e.target.value && setDay(e.target.value));
}
function setDay(date) {
  day = date;
  if (trip.way && day !== today() && !trip.stops.length) { trip.way = false; put("from", data.places[0].name); clearRoute(); }
  tripLine();
  for (const b of $("days").querySelectorAll("button")) {
    b.setAttribute("aria-pressed", b.dataset.id === day);
    if (b.dataset.id === day) $("days").scrollLeft = b.offsetLeft - 60;
  }
  $("other").value = day;
  const hol = holiday(day), known = data.stores.filter((s) => s.special?.[day] != null).length;
  $("holiday").hidden = !hol;
  if (hol) $("holiday").innerHTML = `<b>${esc(hol)}.</b> ${known ? `Only ${known} of ${data.stores.length} stores have posted hours for this day.` : "No store hours are confirmed for this day."} Call the others before you drive.`;
  map.closePopup();
  draw();
  if (route) showRoute();
}
function drawSales() {
  const all = salesOn(day), rows = $("onlyGood").checked ? all.filter((p) => p.score >= 2) : all;
  rows.sort((a, b) => (b.score === 3) - (a.score === 3) || windowOn(a, day)[0] - windowOn(b, day)[0] || b.score - a.score);
  $("salesHead").innerHTML = `Sales ${esc(nice(day))} <small>${rows.length}${rows.length < all.length ? `, ${all.length - rows.length} hidden (score under 2)` : ""}</small>`;
  $("sales").innerHTML = rows.map((p) => `<li data-id="${esc(p.id)}">
      <div class="top"><div>${btn("open", p.id, esc(p.title), "name")}
      <p class="small">${p.score === 3 ? '<mark class="golf">GOLF</mark> ' : ""}${isNew(p) ? "<mark>NEW</mark> " : ""}${[hoursText(p), city(p) + (p.approx ? " (approximate)" : ""), p.score ? p.why : ""].filter(Boolean).map(esc).join(" | ")}</p></div>${addBtn(p)}</div>
      ${p.text ? `<p class="quote">${esc(p.text)}</p>` : ""}</li>`).join("") || `<li class="small">None listed for this day yet.</li>`;
}

// ---------- stops ----------
function drawStops() {
  $("count").textContent = trip.stops.length ? `${trip.stops.length} of ${MAX_STOPS} max` : "";
  $("hint").hidden = trip.stops.length > 0;
  $("stopsBox").hidden = !trip.stops.length;
  $("stops").innerHTML = trip.stops.map((id) => {
    const p = byId.get(id), press = (k) => `aria-pressed="${trip[k] === id}"`;
    return `<li data-id="${esc(id)}" class="${loggedToday(id) ? "done" : ""}">
      <div class="top"><div>${btn("open", id, esc(title(p)), "name")}
      <p class="small ${windowOn(p, day) === "closed" ? "warn" : ""}">${esc(hoursText(p))}</p></div>${addBtn(p)}</div>
      <div class="acts"><label class="mins"><input type="number" data-mins="${esc(id)}" value="${dwell(p)}" min="5" max="180" step="5" inputmode="numeric" aria-label="Minutes at ${esc(title(p))}">min</label>
      ${btn("first", id, "Go first", "sm", press("first"))}${btn("last", id, "Go last", "sm", press("last"))}</div></li>`;
  }).join("");
}
$("stops").addEventListener("change", (e) => {
  const id = e.target.dataset.mins, n = Math.round(+e.target.value);
  if (!id) return;
  if (n > 0) trip.mins[id] = Math.min(n, 180); else delete trip.mins[id];
  changed();
});

const myLoops = () => store.get("loops", []);
function drawLoops() {
  const mine = myLoops();
  $("loops").innerHTML = data.loops.concat(mine).map((l, i) => btn("loop", i, esc(l.name)) + (i < data.loops.length ? "" : btn("droploop", i - data.loops.length, "×", "sm", `aria-label="Delete the ${esc(l.name)} loop"`))).join("")
    + btn("saveloop", "", "Save these stops", "link small", trip.stops.length > 1 ? "" : "hidden");
}
function useLoop(l) {
  const was = snapshot();
  Object.assign(trip, { stops: l.stops.filter((id) => byId.has(id)), first: l.first ?? null, last: l.last ?? null, mins: { ...l.mins }, way: false });
  for (const k of ["from", "to", "leave", "back"]) if (l[k]) put(k, l[k]);
  if (l.dow != null) { let d = firstDay(); while (new Date(d + "T12:00").getDay() !== l.dow) d = plus(d, 1); setDay(d); }
  changed(); build();
  const lost = ["from", "to"].some((k) => l[k] && l[k] !== HERE && !placeBy("name", l[k]));
  toast(`${l.name} loop loaded${lost ? ". Check where it starts and ends" : ""}`, () => restore(was));
}
const snapshot = () => structuredClone({ trip, route, day, set: Object.fromEntries(["from", "to", "leave", "back"].map((k) => [k, $(k).value])) });
// Back to an empty trip from the usual start. A loop's own start (Sunday's) must not stick to the next trip.
function clearTrip(said) {
  const was = snapshot();
  Object.assign(trip, { stops: [], first: null, last: null, mins: {}, way: false });
  for (const k of ["from", "to"]) put(k, data.places[0].name);
  clearRoute(); changed();
  toast(said, () => restore(was));
}
function restore(s) {
  Object.assign(trip, s.trip, { stops: s.trip.stops.filter((id) => byId.has(id)) }); // a route set aside earlier can hold a sale that has ended since
  for (const k in s.set) put(k, s.set[k]);
  clearRoute(); setDay(s.day); changed();
  if (!s.route) return;
  if (s.route.stops.every((x) => byId.has(x.id))) { route = s.route; store.set("route", route); showRoute(); } else build();
}

// ---------- start, end and settings (stay on this device) ----------
// Places you added on this device. One with `until` is temporary: it drops off once that day is over.
const myPlaces = () => store.get("places", []).map((p) => (typeof p === "string" ? { name: p, addr: p } : p)).filter((p) => !(p.until < today())).map((p) => ({ ...p, kind: "start", id: "my-" + p.name }));
const allPlaces = () => [...data.places, ...myPlaces()];
const placeBy = (k, v) => allPlaces().find((p) => p[k] === v);
function savePlaces(list) { store.set("places", list); drawPlaces(); }
// Adds a temporary place, or reuses the one at that address. Returns its name, which is how the rest of the page points at it.
function addPlace({ name, addr, lat, lng, loose }, until) {
  const old = placeBy("addr", addr);
  if (!old) savePlaces([...myPlaces(), { name: placeBy("name", name) ? addr : name, addr, lat, lng, loose, until }]);
  else if (old.until < until) savePlaces(myPlaces().map((p) => (p.id === old.id ? { ...p, until } : p)));
  return placeBy("addr", addr).name;
}
const SETTINGS = ["from", "to", "leave", "back", "dwStore", "dwSale"];
function put(k, v) {
  $(k).value = v;
  if (k === "from" || k === "to") {
    if (!$(k).value) $(k).selectedIndex = 0; // a saved loop can name a place that's gone
    v = $(k).dataset.was = $(k).value;
  }
  store.set("f." + k, v); tripLine();
}
function setEnd(k, v) {
  if (k === "from") { // a start you choose wins over "from here"
    if (v !== HERE) trip.way = false;
    if (route) route.here = false;
  }
  put(k, v); changed();
}
function drawPlaces() {
  for (const k of ["from", "to"]) {
    $(k).innerHTML = allPlaces().map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("") + `<option value="${HERE}">Where I am now</option><option value="${NEW}">Another address…</option>`;
    $(k).value = store.get("f." + k, "");
    if (!$(k).value) $(k).selectedIndex = 0;
    $(k).dataset.was = $(k).value;
  }
  $("mine").innerHTML = myPlaces().map((p) => btn("drop", p.id, `${esc(p.name)}${p.until ? `, until ${wd(p.until)}` : ""} ×`, "sm", `aria-label="Remove ${esc(p.name)}"`)).join("");
  drawWays(); tripLine();
}
const placeName = (v) => (v === HERE ? "where I am" : v);
const onMyWay = () => trip.way && day === today();
function tripLine() { $("tripLine").textContent = `${placeName($("from").value)} to ${placeName($("to").value)}, ${onMyWay() ? "leaving now" : `leave ${hhmm(toMin($("leave").value || "09:30"))}, back by ${hhmm(toMin($("back").value || "15:00"))}`}`; }
for (const k of SETTINGS) $(k).addEventListener("change", () => {
  if ($(k).value === NEW) { $(k).value = $(k).dataset.was; openFinder(k); }
  else setEnd(k, $(k).value);
});

// ---------- address search ----------
let adding = "from", hits = [], asked = 0;
function openFinder(k) {
  adding = k; asked++; $("npGo").disabled = false;
  $("npFor").textContent = { from: "Start from another address", to: "End at another address", way: "Where are you headed?" }[k];
  $("npAddr").value = $("npMsg").textContent = $("npHits").innerHTML = "";
  $("finder").showModal();
}
$("npForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const typed = $("npAddr").value.replace(/\s+/g, " ").trim();
  if (!typed) return;
  const me = ++asked; // an answer that comes back after you closed the box is dropped
  $("npGo").disabled = true; $("npHits").innerHTML = ""; $("npMsg").textContent = "Searching…";
  if (touch) $("npAddr").blur(); // puts the keyboard away, it covers the answers
  try {
    const list = await lookUp(typed);
    if (me !== asked) return;
    hits = list;
    $("npMsg").textContent = hits.length ? "Choose one:" : `Nothing found for "${typed}". ${/^\d+\s/.test(typed) && !streetAndZip(typed).zip ? "Add the zip code and try again." : "Check the spelling, or try a place nearby."}`;
    $("npHits").innerHTML = hits.map((h, i) => `<li>${btn("use", i, `<b>${esc(h.name)}</b><small>${esc(h.addr.startsWith(h.name + ", ") ? h.addr.slice(h.name.length + 2) : h.addr)}</small>${h.loose ? `<small class="wait">Street or area only, so the pin is rough</small>` : ""}`, "hit")}</li>`).join("");
  } catch { if (me === asked) $("npMsg").innerHTML = '<span class="warn">The address search didn\'t answer. Check your connection and try again.</span>'; }
  if (me === asked) $("npGo").disabled = false;
});
// Nominatim (OpenStreetMap) allows one search a second and none while you type, so it runs when you tap Search. If it finds no
// house, it tries the street with the zip, then the zip alone, so any real address ends up somewhere useful.
// Photon has the same map data and forgives typos: it covers misspelled place names, and days when Nominatim is down.
async function lookUp(typed) {
  const get = async (url, q, ms) => {
    const r = await fetch(`${url}?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(r.status);
    return r.json();
  };
  const osm = async (q) => (await get("https://nominatim.openstreetmap.org/search", { q, format: "jsonv2", addressdetails: 1, limit: 5, countrycodes: "us", bounded: 1, viewbox: [AREA.w, AREA.n, AREA.e, AREA.s] }, 6000)).map((x) => fromOsm(x, typed));
  const photon = async () => (await get("https://photon.komoot.io/api/", { q: typed, limit: 5, bbox: [AREA.w, AREA.s, AREA.e, AREA.n] }, 10000)).features.map((f) => fromPhoton(f, typed));
  const again = async (q) => { await new Promise((ok) => setTimeout(ok, 1000)); return osm(q).catch(() => []); };
  let list = await osm(typed).catch(photon);
  if (/^\d+\s/.test(typed)) {
    const { street, zip } = streetAndZip(typed), short = [street, zip].filter(Boolean).join(", ");
    if (list.every((h) => h.loose) && short !== typed) list = [...(await again(short)), ...list];
    if (!list.length && zip) list = await again(zip);
  } else if (!list.length) list = await photon();
  // The same mall can come back twice, as a shop and as an area, and a long road once per stretch.
  const seen = new Set(), key = (h) => (h.loose ? h.addr : [h.name, h.lat.toFixed(2), h.lng.toFixed(2)].join());
  return list.sort((a, b) => !!a.loose - !!b.loose).filter((h) => !seen.has(key(h)) && seen.add(key(h))).slice(0, 5);
}
const whereIAm = () => new Promise((ok, no) => {
  const fail = () => no(new Error("Couldn't get your location. Allow it for this page, or pick a start address."));
  if (!navigator.geolocation) return fail();
  navigator.geolocation.getCurrentPosition((g) => ok({ here: true, name: "here", addr: "", lat: g.coords.latitude, lng: g.coords.longitude }), fail, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
});
async function findPlace(name) {
  if (name === HERE) return whereIAm();
  const p = placeBy("name", name);
  if (!p) throw new Error("That place is no longer on this device. Pick another one.");
  if (p.lat != null) return p;
  const [hit] = await lookUp(p.addr).catch(() => []); // typed into the first version, which saved no position
  if (!hit) throw new Error(`Couldn't find "${p.addr}". Remove it and add it again.`);
  return { ...hit, ...p };
}

// ---------- stops on my way (phones) ----------
function drawWays() {
  const was = store.get("parked");
  $("ways").innerHTML = allPlaces().map((p) => btn("way", p.name, esc(p.name), "")).join("") + btn("find", "way", "Another address…", "")
    + (was?.day >= today() ? btn("unpark", "", `Back to your ${was.day === today() ? "earlier" : wd(was.day, "long")} route, ${plural(was.trip.stops.length, "stop")}`, "link small") : "");
}
// From where you are now to one of your places: the best stops in between, starting from an empty trip.
function onWay(name) {
  if (onMyWay() && name === $("to").value) { map.closePopup(); return build(); } // the same way again, from where you've got to
  const was = snapshot(), parked = store.get("parked"), had = trip.stops.length;
  if (had && !trip.way) store.set("parked", { ...was, day: route?.day ?? day }); // a planned route waits until you come back to it
  clearRoute();
  Object.assign(trip, { stops: [], first: null, last: null, mins: {}, way: true });
  put("from", HERE); put("to", name);
  if (day !== today()) setDay(today());
  map.closePopup(); changed(); drawWays(); build();
  if (had) toast(`${plural(had, "stop")} ${was.trip.way ? "cleared" : "set aside"}`, () => { store.set("parked", parked); restore(was); drawWays(); });
}

// ---------- the route ----------
async function osrm(pts, path, extra) {
  const at = pts.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(";");
  const j = await fetch(`https://router.project-osrm.org/${path}/v1/driving/${at}?${extra}`, { signal: AbortSignal.timeout(12000) }).then((r) => r.json());
  if (j.code !== "Ok") throw new Error(j.code);
  return j;
}
const unsure = (p, date) => !windowOn(p, date) || p.approx || has(p, "hours not listed");
const odds = (p, date) => { const all = visits(p.id); return { score: p.score, golf: all.filter((v) => v.golf).length, seen: all.length, unsure: unsure(p, date) }; };
// Open, not visited this week, and best for a small detour from a straight line between any two points of the route.
function nearby(pts, skip, date) {
  const legs = pts.flatMap((a, i) => pts.slice(i + 1).map((b) => [a, b, crowMinutes(a, b)]));
  return places.filter((p) => p.lat != null && !skip.includes(p.id) && !trip.stops.includes(p.id) && visible(p, date) && windowOn(p, date) !== "closed" && !recent(p.id))
    .map((p) => [cost({ added: Math.min(...legs.map(([a, b, ab]) => crowMinutes(a, p) + crowMinutes(p, b) - ab)), wait: 0 }, odds(p, date)), p])
    .sort((a, b) => a[0] - b[0]).slice(0, 60).map((x) => x[1]);
}

let turn = 0, timer;
async function build({ here = false, quiet = false } = {}) {
  const me = ++turn, on = day, way = onMyWay();
  here ||= way;
  clearTimeout(timer);
  const say = (html) => { if (me === turn) { $("result").hidden = false; $("summary").innerHTML = html; } };
  const ids = trip.stops.filter((id) => !(here && loggedToday(id)));
  if (!ids.length && !way) { if (!here) clearRoute(); return say(here ? "Every stop is logged, so there's nothing left to plan." : "Add at least one stop first."); }
  if (!quiet) {
    for (const k of ["maps", "plan", "sug"]) $(k).innerHTML = "";
    $("tools").hidden = $("qr").hidden = true;
    $("routeHead").textContent = way ? `On the way to ${$("to").value}` : `Route for ${nice(on)}`;
    say("Working out the route…");
    $("result").scrollIntoView({ block: innerWidth < 900 ? "start" : "nearest" });
  }
  let S, E;
  const from = here ? HERE : $("from").value;
  try {
    // Adding a stop where the phone can't see the sky: the spot it had last will do.
    S = await findPlace(from).catch((err) => { if (quiet && from === HERE && route?.S.here) return route.S; throw err; });
    E = await findPlace($("to").value);
  } catch (err) {
    if (me !== turn) return;
    const warn = `<p class="warn">${esc(err.message)}</p>`;
    if (!route) return say(warn);
    showRoute(); $("summary").insertAdjacentHTML("afterbegin", warn); // keep the route you had
    return;
  }

  const spec = (p) => ({ win: windowOn(p, on), dwell: dwell(p) }), spot = (id) => { const i = ids.indexOf(id); return i < 0 ? null : i; };
  const stops = ids.map((id) => byId.get(id)), specs = stops.map(spec);
  const extras = ids.length < MAX_STOPS ? nearby([S, ...stops, E], ids, on) : [], extraSpecs = extras.map((p) => ({ win: likelyWindow(p, on), dwell: dwell(p) }));
  const lock = { first: here ? null : spot(trip.first), last: spot(trip.last) };
  const leave = toMin($("leave").value || "09:30"), back = way ? 1440 : toMin($("back").value || "15:00");
  const depart = here ? nowMin() : on === today() ? Math.max(leave, nowMin()) : leave;

  const pts = [S, ...stops, E, ...extras];
  let dur, guessed = false;
  try {
    const j = await osrm(pts, "table", "annotations=duration");
    dur = j.durations.map((r, a) => r.map((s, b) => (s == null ? crowMinutes(pts[a], pts[b]) : (s / 60) * DRIVE_FACTOR)));
  } catch { guessed = true; dur = pts.map((a) => pts.map((b) => crowMinutes(a, b))); }

  const r = bestOrder(specs, dur, depart, lock);
  const rank = (x) => cost(x, odds(extras[x.extra], on));
  const sug = r.finish > back ? [] : detours(r.order, specs, extraSpecs, dur, depart, lock).filter((x) => x.finish <= back && x.wait <= 30).sort((a, b) => rank(a) - rank(b)).slice(0, way ? 8 : 6);
  let miles = null, geo = null;
  if (!guessed) try { // no answer above means none here either
    const j = await osrm([S, ...r.order.map((i) => stops[i]), E], "route", "overview=full&geometries=geojson");
    miles = j.routes[0].distance / 1609.34; geo = j.routes[0].geometry;
  } catch {}
  if (me !== turn) return;
  // A temporary place stays at least until the day it's used for.
  for (const p of [S, E]) if (p.until < on) { addPlace(p, on); draw(); }
  route = { day: on, way, here, depart, finish: r.finish, drive: r.drive, missed: r.missed, back, miles, geo, guessed, S, E,
    stops: r.plan.map(({ stop, drive, arrive, start, status }) => ({ id: ids[stop], drive, arrive, start, status })),
    sug: sug.map((x) => ({ id: extras[x.extra].id, added: x.added, arrive: x.arrive })) };
  store.set("route", route);
  showRoute(!quiet);
}
function clearRoute() {
  turn++; route = null; store.set("route", null);
  $("result").hidden = true; numbers.clearLayers(); line?.remove();
  $("stopsBox").open = true;
}
// Something about the trip changed: save it, redraw, and refresh the route if one is showing.
function changed() {
  store.set("trip", trip);
  draw(); drawLoops();
  clearTimeout(timer);
  if (!route) return;
  if (!trip.stops.length && !onMyWay()) return clearRoute();
  timer = setTimeout(() => build({ here: route?.here && day === today(), quiet: true }), 500);
}

function showRoute(fit) {
  const { S, E, stops, way } = route, at = stops.map((s) => byId.get(s.id)), live = route.day === today();
  numbers.clearLayers(); line?.remove();
  line = (route.geo ? L.geoJSON(route.geo, { interactive: false, style: { color: "#d6127e", weight: 5, opacity: 0.75 } })
    : L.polyline([S, ...at, E].map((p) => [p.lat, p.lng]), { interactive: false, color: "#d6127e", weight: 4, dashArray: "6 6" })).addTo(map);
  const dot = (p, text, cls = "") => L.marker([p.lat, p.lng], { interactive: false, icon: L.divIcon({ className: "", html: `<div class="num ${cls}">${text}</div>`, iconSize: [24, 24] }) }).addTo(numbers);
  dot(E, way ? "End" : "E", way ? "end word" : "end"); dot(S, S.here ? "" : "S", S.here ? "me" : "end"); // suggestions use the letters A to H
  at.forEach((p, i) => dot(p, i + 1));
  const picks = route.sug.map((x) => ({ ...x, p: byId.get(x.id) })).filter((x) => x.p && !trip.stops.includes(x.id)), letter = (i) => "ABCDEFGH"[i];
  if (way) picks.forEach((x, i) => dot(x.p, letter(i), "sug"));
  if (fit) {
    const box = line.getBounds();
    if (way) for (const x of picks) box.extend([x.p.lat, x.p.lng]);
    map.fitBounds(box, { padding: [30, 30], animate: false }); $("stopsBox").open = false;
  }

  $("result").hidden = $("tools").hidden = false;
  $("routeHead").textContent = way ? `On the way to ${E.name}` : `Route for ${nice(route.day)}`;
  const back = way ? 1440 : toMin($("back").value || "15:00");
  $("summary").innerHTML = `<p><b>Leave ${esc(S.name)} at ${hhmm(route.depart)}, reach ${esc(E.name)} at ${hhmm(route.finish)}</b></p>
    <p class="small">${Math.round(route.drive)} min driving${route.miles ? `, ${route.miles.toFixed(1)} mi` : ""}</p>`
    + [route.day !== day && `You're looking at ${nice(day)}. Tap Build route to plan that day instead.`,
      route.guessed && "The drive-time server didn't answer, so these times are rough. Google Maps will have better ones.",
      route.missed && `${plural(route.missed, "stop")} won't be open long enough when you get there. Marked in red.`,
      route.finish > back && `That's after your ${hhmm(back)} back-by time. Drop a stop or leave earlier.`].filter(Boolean).map((t) => `<p class="warn">${esc(t)}</p>`).join("");

  const links = mapsLinks([S.here ? "" : mapsPoint(S), ...at.map(mapsPoint), mapsPoint(E)]);
  $("maps").innerHTML = links.map((u, i) => `<a class="btn go" href="${esc(u)}" target="_blank" rel="noopener noreferrer">Open in Google Maps${links.length > 1 ? `, part ${i + 1} of ${links.length}` : ""}</a>`).join("");
  $("plan").innerHTML = stops.map((s, i) => {
    const p = at[i], w = windowOn(p, route.day), opens = i === 0 && trip.first === p.id && Array.isArray(w) && s.arrive > w[0] + 5 && w[0] - s.drive;
    const note = s.status === "closed" ? `<p class="small warn">${w === "closed" ? "Closed that day" : `Closes at ${hhmm(w[1])}, not enough time`}</p>`
      : s.status === "wait" ? `<p class="small wait">Opens ${hhmm(s.start)}, a ${Math.round(s.start - s.arrive)} min wait${i ? "" : `. Leave at ${hhmm(s.start - s.drive)} to skip it`}</p>`
      : s.status === "unverified" ? `<p class="small wait">${esc(hoursText(p, route.day))}</p>` : "";
    return `<li data-id="${esc(p.id)}" class="${loggedToday(p.id) ? "done" : ""}">
      <div class="top"><div><span class="t">${i + 1}. ${hhmm(s.arrive)}</span> ${btn("open", p.id, esc(title(p)), "name")}
      <p class="small">${Math.round(s.drive)} min drive, stay ${dwell(p)} min</p></div>${out("https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + encodeURIComponent(mapsPoint(p)), "Drive")}</div>${note}
      ${opens ? `<p class="small wait">To be there when it opens at ${hhmm(w[0])}, leave at ${hhmm(opens)}</p>` : ""}
      ${has(p, "hours not listed") ? '<p class="small wait">Hours not listed. Planned as if it runs 8:00a to 2:00p</p>' : ""}
      ${p.approx ? `<p class="small wait">Approximate location. ${p.url ? "Get the address from the listing" : ""}</p>` : ""}
      ${live || p.url ? `<div class="acts">${live ? logBtns(p) : ""}${out(p.url, "Listing")}</div>` : ""}</li>`;
  }).join("");
  $("replan").hidden = !live;
  $("send").hidden = !canHover || !stops.length;
  $("email").hidden = !data.email || !stops.length;
  $("copyRoute").hidden = !stops.length;
  if (data.email) Object.assign($("email"), { href: emailLink(), target: touch ? "" : "_blank" }); // a mailto in a new tab leaves an empty tab on iPhones
  const left = "Places you visited in the last 7 days are left out.";
  $("sug").innerHTML = picks.length ? `<h3>${way ? "Best stops, best first" : "On the way"}</h3><ul class="list">` + picks.map(({ p, added, arrive }, i) => `<li data-id="${esc(p.id)}"><div class="top"><div>
      <span class="t">${way ? letter(i) + ". " : ""}+${Math.max(1, Math.round(added))} min</span> ${btn("open", p.id, esc(title(p)), "name")}
      <p class="small">${p.score === 3 ? '<mark class="golf">GOLF</mark> ' : ""}${[arrive && `There by ${hhmm(arrive)}`, hoursText(p, route.day), recordText(p.id) || (p.score ? p.why : "")].filter(Boolean).map(esc).join(" | ")}</p></div>${addBtn(p)}</div></li>`).join("")
    + `</ul><p class="small">Minutes are extra driving only. Each stop also takes its time inside. ${left}</p>` : way ? `<p>Nothing ${stops.length ? "else " : ""}on the way is open long enough for a stop. ${left}</p>` : "";
}
const routeText = () => [`Route for ${nice(route.day)}: leave ${route.S.name} ${hhmm(route.depart)}, ${route.E.name} by ${hhmm(route.finish)}`,
  ...route.stops.map((s, i) => { const p = byId.get(s.id); return `${i + 1}. ${hhmm(s.arrive)} ${title(p)}, ${p.addr}${s.status === "closed" ? " (closed)" : s.status === "wait" ? ` (opens ${hhmm(s.start)})` : ""}`; }),
  ...[...$("maps").querySelectorAll("a")].map((a) => a.href)].join("\n");

// ---------- send to phone ----------
function routeLink() {
  const end = (p) => { const i = data.places.findIndex((x) => x.name === p.name); return p.here ? "h" : i < 0 ? p : i; };
  return location.origin + location.pathname + packRoute({ ...trip, stops: route.stops.map((s) => s.id), day: route.day, leave: $("leave").value, ends: [end(route.S), end(route.E)] });
}
// Opens a filled-in email to yourself; you press Send. The address comes from the encrypted data, never from this file.
// Phones open their mail app. Computers open Gmail, because mailto: does nothing there without a mail program set up.
function emailLink() {
  const enc = encodeURIComponent, subject = enc(`Thrift route, ${wd(route.day, "long")} ${md(route.day)}, ${plural(route.stops.length, "stop")}`);
  const body = enc(`${routeText()}\n\nOpen it on the thrift map:\n${routeLink()}`.replace(/\n/g, "\r\n"));
  return touch ? `mailto:${data.email}?subject=${subject}&body=${body}` : `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(data.email)}&su=${subject}&body=${body}`;
}
$("send").addEventListener("click", async () => {
  if (!$("qr").hidden) { $("qr").hidden = true; return; }
  const url = routeLink();
  if (!window.qrcode) await new Promise((ok) => {
    const s = Object.assign(document.createElement("script"), { src: "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js", crossOrigin: "anonymous", onload: ok, onerror: ok,
      integrity: "sha512-ZDSPMa/JM1D+7kdg2x3BsruQ6T/JpJo3jWDWkCZsP+5yVyp1KfESqLI+7RqB5k24F7p2cV7i2YHh/890y6P6Sw==" });
    document.head.append(s);
  });
  let svg = "";
  if (window.qrcode) { const q = window.qrcode(0, "L"); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 12, scalable: true }); }
  const own = [route.S, route.E].filter((p) => !p.here && !data.places.some((x) => x.name === p.name)).map((p) => p.name);
  $("qr").innerHTML = `${svg}<p class="small">${svg ? `Point your phone's camera at this. It holds the stops and times${own.length ? `, and the address of ${esc([...new Set(own)].join(" and "))}` : ", no addresses"}.` : "Couldn't draw the code. Copy the link instead."}</p>`;
  const b = Object.assign(document.createElement("button"), { type: "button", className: "sm", textContent: "Copy the link" });
  b.addEventListener("click", () => copy(url, b));
  $("qr").append(b);
  $("qr").hidden = false;
});
function openSent() {
  const r = unpackRoute(location.hash);
  if (!r) return false;
  history.replaceState(null, "", location.pathname + location.search);
  const was = snapshot(), stops = r.stops.filter((id) => byId.has(id)).slice(0, MAX_STOPS);
  Object.assign(trip, { stops, first: r.first, last: r.last, mins: r.mins, way: false });
  if (r.leave) put("leave", r.leave);
  const until = r.day < today() ? today() : r.day;
  const ends = r.ends?.map((e) => (e === "h" ? HERE : typeof e === "number" ? data.places[e]?.name : addPlace(e, until))), known = ends?.every(Boolean);
  if (known) { put("from", ends[0]); put("to", ends[1]); }
  setDay(until);
  changed(); build();
  toast(`Opened your route, ${plural(stops.length, "stop")}${stops.length < r.stops.length ? " (some sales have ended)" : ""}${known ? "" : ". Check where it starts and ends"}`, () => restore(was));
  return true;
}
addEventListener("hashchange", () => data && openSent()); // before the passcode, the link waits for begin()

// ---------- visit log ----------
const fresh = () => log.filter((v) => localDay(v) > data.record.through);
function drawLog() {
  const n = fresh().length;
  $("logInfo").textContent = n ? `${plural(n, "visit")} logged on this device since ${md(data.record.through)}. Copy them to Claude to keep them for good.` : `Your notes cover visits through ${md(data.record.through)}. Log new ones from a pin or from the route.`;
  $("copyLog").hidden = !n;
}
$("copyLog").addEventListener("click", (e) => copy("Thrift map visit log:\n" + fresh().map((v) => `${localDay(v)} | ${byId.has(v.id) ? title(byId.get(v.id)) : v.id} | ${LOGGED[v.what]}`).join("\n"), e.currentTarget));

// ---------- small things ----------
async function copy(text, b) {
  const was = b.textContent;
  try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Couldn't copy"; }
  setTimeout(() => (b.textContent = was), 1500);
}
let gone;
function toast(text, undo, ms = undo ? 8000 : 3000) {
  $("toast").textContent = text;
  if (undo) { const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Undo" }); b.addEventListener("click", () => { $("toast").hidden = true; undo(); }); $("toast").append(b); }
  $("toast").hidden = false;
  clearTimeout(gone); gone = setTimeout(() => ($("toast").hidden = true), ms);
}

const ACTIONS = {
  day: (id) => setDay(id),
  open: (id) => openPlace(byId.get(id) ?? placeBy("id", id)),
  from: (name) => { setEnd("from", name); openPlace(placeBy("name", name)); },
  to: (name) => { setEnd("to", name); openPlace(placeBy("name", name)); },
  find: (k) => openFinder(k),
  shut: () => $("finder").close(),
  use(i) {
    const name = addPlace(hits[i], adding !== "way" && day > today() ? day : today());
    $("finder").close();
    if (adding === "way") return onWay(name);
    ACTIONS[adding](name);
  },
  keep(id) {
    const p = placeBy("id", id), name = prompt("Name for this place", p.name)?.replace(/\s+/g, " ").trim();
    if (!name) return;
    if (name !== p.name && placeBy("name", name)) return toast(`You already have a place called ${name}`);
    const used = ["from", "to"].filter((k) => $(k).value === p.name);
    savePlaces(myPlaces().map((x) => (x.id === id ? { ...x, name, until: undefined } : x)));
    for (const k of used) put(k, name);
    changed(); openPlace(placeBy("name", name)); toast(`${name} stays on this device`);
  },
  drop(id) {
    const was = store.get("places"), { name } = placeBy("id", id);
    savePlaces(myPlaces().filter((p) => p.id !== id)); map.closePopup(); changed();
    toast(`${name} removed`, () => { savePlaces(was); changed(); });
  },
  way: (name) => onWay(name),
  unpark() {
    const now = snapshot(), was = store.get("parked"), swap = (parked, to) => { store.set("parked", parked); restore(to); drawWays(); };
    swap(null, was);
    toast("Your earlier route is back", () => swap(was, now));
  },
  toggle(id) {
    const i = trip.stops.indexOf(id);
    if (i < 0 && trip.stops.length >= MAX_STOPS) return toast(`${MAX_STOPS} stops is the most one route can hold. Remove one first.`);
    if (i < 0) trip.stops.push(id); else trip.stops.splice(i, 1);
    if (i >= 0) for (const k of ["first", "last"]) if (trip[k] === id) trip[k] = null;
    map.closePopup(); hideTip(); changed();
    toast(`${title(byId.get(id))} ${i < 0 ? "added" : "removed"}. ${plural(trip.stops.length, "stop")}`);
  },
  first: (id) => pin(id, "first", "last"),
  last: (id) => pin(id, "last", "first"),
  log(id, b) { log.push({ id, what: b.dataset.what, at: new Date().toISOString() }); logChanged(id); },
  unlog(id) { log.splice(log.lastIndexOf(loggedToday(id)), 1); logChanged(id); },
  loop: (i) => useLoop(data.loops.concat(myLoops())[i]),
  saveloop() {
    const name = prompt("Name for this loop")?.trim();
    if (!name) return;
    store.set("loops", [...myLoops().filter((l) => l.name !== name), { name, ...structuredClone(trip), from: $("from").value, to: $("to").value, leave: $("leave").value, back: $("back").value }]);
    const own = myPlaces().filter((p) => p.until && [$("from").value, $("to").value].includes(p.name)).map((p) => p.name);
    if (own.length) savePlaces(myPlaces().map((p) => (own.includes(p.name) ? { ...p, until: undefined } : p))); // the loop needs them for good
    drawLoops(); toast(`${name} saved on this device${own.length ? `, and so is ${own.join(" and ")}` : ""}`);
  },
  droploop(i) {
    const was = myLoops();
    store.set("loops", was.toSpliced(+i, 1)); drawLoops();
    toast(`${was[i].name} loop deleted`, () => { store.set("loops", was); drawLoops(); });
  },
};
function pin(id, k, other) { trip[k] = trip[k] === id ? null : id; if (trip[other] === id) trip[other] = null; changed(); }
function logChanged(id) {
  store.set("log", log);
  draw();
  if (route) showRoute();
  if (openId === id) popup.setContent(popupHtml(byId.get(id)));
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const { act, id } = b.dataset, home = b.closest("section") ?? document;
  ACTIONS[act](id, b);
  // The lists are redrawn on every change: keep keyboard focus on the same button.
  if (!b.isConnected) home.querySelector(`button[data-act="${act}"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
});

// ---------- start ----------
function begin(opened) {
  data = opened;
  places = [...data.stores, ...data.sales.items.map((s) => ({ ...s, kind: "sale" }))];
  data.places = data.places.map((p, i) => ({ ...p, id: "start-" + i, kind: "start" }));
  byId = new Map(places.map((p) => [p.id, p]));
  $("app").hidden = false;
  $("onway").hidden = !touch;
  makeMap();

  // Addresses typed into the old version stay available as places.
  if (!store.get("f.from")) for (const a of [store.get("f.start"), store.get("f.end")]) if (a && !allPlaces().some((p) => p.addr === a || p.name === a)) store.set("places", [...myPlaces(), { name: a, addr: a }]);
  drawPlaces();
  for (const k of ["from", "to"]) put(k, $(k).value); // forgets a temporary place that has run out
  for (const k of SETTINGS.slice(2)) $(k).value = store.get("f." + k, $(k).value);
  tripLine();

  trip.stops = trip.stops.filter((id) => byId.has(id));
  $("onlyGood").checked = store.get("onlyGood", false);
  $("onlyGood").addEventListener("change", (e) => { store.set("onlyGood", e.target.checked); draw(); });
  $("showClosed").addEventListener("change", draw);
  $("filters").innerHTML = Object.entries(KINDS).map(([k, v]) => `<label class="check"><input type="checkbox" data-k="${k}" ${shown[k] ? "checked" : ""}><span class="dot" style="background:${v.color}"></span>${v.label}</label>`).join("");
  $("filters").addEventListener("change", (e) => { shown[e.target.dataset.k] = e.target.checked; store.set("shown", shown); draw(); });
  $("names").innerHTML = data.stores.map((s) => `<option value="${esc(s.name)}">`).join("");
  $("find").addEventListener("input", (e) => {
    const p = data.stores.find((s) => s.name.toLowerCase() === e.target.value.trim().toLowerCase());
    if (p) { e.target.value = ""; e.target.blur(); openPlace(p); }
  });

  $("build").addEventListener("click", () => build());
  $("replan").addEventListener("click", () => { if (day !== today()) setDay(today()); build({ here: true }); });
  $("clear").addEventListener("click", () => (trip.stops.length || trip.way) && clearTrip("Cleared"));
  $("copyRoute").addEventListener("click", (e) => copy(routeText(), e.currentTarget));
  $("lockNow").addEventListener("click", () => { localStorage.removeItem("tm.key"); location.reload(); });

  if (canHover) {
    const side = document.querySelector("aside");
    side.addEventListener("mouseover", (e) => {
      const li = e.target.closest("li[data-id]"), p = li && byId.get(li.dataset.id);
      if (!p) return hideTip();
      const wide = innerWidth >= 900;
      showTip(p, wide ? side.getBoundingClientRect().left : e.clientX, wide ? li.getBoundingClientRect().top + 24 : e.clientY + 40, [], wide);
    });
    side.addEventListener("mouseleave", hideTip);
    side.addEventListener("scroll", hideTip);
  }

  const { updated, sources, facebook } = data.sales, age = (Date.now() - new Date(updated)) / 36e5;
  $("asof").textContent = `Sales updated ${new Date(updated).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}`;
  $("stale").hidden = age <= 26;
  $("stale").textContent = `Sales are ${Math.round(age)} hours old. The last two refreshes didn't run`;
  $("sources").textContent = `Sales come from ${sources}, twice a day.${facebook ? ` Facebook was last read ${wd(facebook)} ${md(facebook)}.` : ""} Store hours were read on Google Maps ${md(data.checked)}.`;

  drawDays(); drawLoops();
  const last = store.get("route"), ahead = last?.day >= today(), gone = ahead ? last.stops.filter((s) => !byId.has(s.id)).length : 0;
  if (trip.way && !ahead) { trip.way = false; put("from", data.places[0].name); }
  setDay(ahead ? last.day : firstDay());
  if (!openSent()) {
    if (ahead && !gone) { route = last; showRoute(true); }
    else if (ahead) { build({ here: last.here && last.day === today() }); toast(`${plural(gone, "stop")} on your route ${gone === 1 ? "is" : "are"} no longer listed`, null, 8000); }
    else if (last && trip.stops.length) clearTrip(`The route for ${wd(last.day, "long")} ${md(last.day)} is over, so its stops were cleared`);
  }

  // Phones keep the page alive for days. Coming back to it on a new day, or hours later, loads the current sales,
  // but only if the site answers: with no signal the old map is better than an error page.
  const loaded = Date.now(), loadedDay = today();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || (loadedDay === today() && Date.now() - loaded < 3 * 36e5)) return;
    fetch("data.json", { method: "HEAD", cache: "no-store" }).then((r) => r.ok && location.reload()).catch(() => {});
  });
}
unlock();
