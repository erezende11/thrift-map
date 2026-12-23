// Route ordering with open hours. Pure functions, used by app.js and route.test.mjs.
// Times are minutes after midnight. Durations are minutes.

// OSRM times assume no traffic or lights. Base Sunday route 2026-12-20: OSRM said 51 min, Google Maps 1 hr 7 min.
// ponytail: one global factor; recalibrate from real drive times after a few routes.
export const DRIVE_FACTOR = 1.3;

export const DWELL = { thrift: 30, antique: 30, bin: 25, golf: 15, pawn: 15, sale: 20 };

// "9:30-19" -> [570, 1140]; "" -> "closed"; null/undefined -> null (not verified)
export function parseHours(s) {
  if (s === "") return "closed";
  if (!s) return null;
  const m = (t) => { const [h, mm = 0] = t.split(":").map(Number); return h * 60 + mm; };
  const [a, b] = s.split("-");
  return [m(a), m(b)];
}

// Days when stores drop or change their normal hours. ponytail: Easter is a list, add 2031 when it matters.
const FIXED = { "01-01": "New Year's Day", "07-04": "July 4th", "12-24": "Christmas Eve", "12-25": "Christmas Day", "12-31": "New Year's Eve" };
const EASTER = ["2027-03-28", "2028-04-16", "2029-04-01", "2030-04-21"];
const weekday = (date) => new Date(date + "T12:00:00").getDay();
export function holiday(date) {
  if (EASTER.includes(date)) return "Easter";
  const [, m, d] = date.split("-");
  if (m === "11" && +d >= 22 && +d <= 28 && weekday(date) === 4) return "Thanksgiving";
  return FIXED[`${m}-${d}`] ?? null;
}

// A store's normal hours for that weekday, holiday or not.
export const usualHours = (p, date) => (p.hours ? parseHours(p.hours[weekday(date)]) : null);

// Open window for a place on a date ("YYYY-MM-DD"). Stores carry hours[Sun..Sat], plus special{date: hours}
// for holidays that were checked; sales carry days[{date,open,close}]. An unchecked holiday is "not verified".
export function windowOn(p, date) {
  if (p.hours) {
    if (p.special && date in p.special) return parseHours(p.special[date]);
    const w = usualHours(p, date);
    return holiday(date) && w !== "closed" ? null : w;
  }
  const d = (p.days || []).find((x) => x.date === date);
  return d ? parseHours(`${d.open}-${d.close}`) : "closed";
}

// Straight-line fallback when the routing server is down: km * 1.35 road factor at 45 km/h, plus 2 min.
export function crowMinutes(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(h));
  return km === 0 ? 0 : (km * 1.35 / 45) * 60 + 2;
}

// Step from `t` (leaving the previous point) to stop with window w, travel minutes d, dwell minutes.
function visit(t, d, w, dwell) {
  const arrive = t + d;
  if (w === "closed") return { arrive, start: arrive, leave: arrive + dwell, bad: 1, status: "closed" };
  if (!w) return { arrive, start: arrive, leave: arrive + dwell, bad: 0, status: "unverified" };
  const start = Math.max(arrive, w[0]);
  if (start + dwell > w[1]) return { arrive, start, leave: start + dwell, bad: 1, status: "closed" };
  return { arrive, start, leave: start + dwell, bad: 0, status: start > arrive ? "wait" : "ok" };
}

// Walk a sequence of stops {at: row in dur, win, dwell, stop} and time every arrival.
function schedule(seq, dur, depart, end) {
  let t = depart, at = 0, missed = 0, drive = 0;
  const plan = seq.map((s) => {
    const d = dur[at][s.at], v = visit(t, d, s.win, s.dwell);
    t = v.leave; at = s.at; missed += v.bad; drive += d;
    return { stop: s.stop, drive: d, ...v };
  });
  return { plan, missed, drive: drive + dur[at][end], finish: t + dur[at][end] };
}
const steps = (order, stops) => order.map((k) => ({ stop: k, at: k + 1, win: stops[k].win, dwell: stops[k].dwell }));

// Best order of stops. dur[i][j] in minutes over points [start, ...stops, end, ...anything].
// stops[k] = { win, dwell }. lock.first / lock.last pin a stop (index) to an end of the route.
// Exact DP over subsets, minimizing (stops missed, finish time).
// ponytail: exact DP is 2^n * n^2; capped at 13 stops (~1.4M steps). Add insertion + 2-opt if routes get longer.
export const MAX_STOPS = 13;
export function bestOrder(stops, dur, depart, lock = {}) {
  const n = stops.length, first = lock.first ?? -1;
  if (n > MAX_STOPS) throw new Error(`Pick at most ${MAX_STOPS} stops`);
  const last = lock.last === first && n > 1 ? -1 : lock.last ?? -1;
  const N = 1 << n, end = n + 1;
  // May stop j be visited right after the set m?
  const ok = (m, j) => (first < 0 || m !== 0 || j === first) && (last < 0 || (j === last) === ((m | (1 << j)) === N - 1));
  const better = (a, b) => !b || a.bad < b.bad || (a.bad === b.bad && a.t < b.t);
  const best = Array.from({ length: N }, () => new Array(n).fill(null));
  for (let j = 0; j < n; j++) {
    if (!ok(0, j)) continue;
    const v = visit(depart, dur[0][j + 1], stops[j].win, stops[j].dwell);
    best[1 << j][j] = { bad: v.bad, t: v.leave, prev: -1 };
  }
  for (let m = 1; m < N; m++)
    for (let i = 0; i < n; i++) {
      const s = best[m][i];
      if (!s) continue;
      for (let j = 0; j < n; j++) {
        if (m & (1 << j) || !ok(m, j)) continue;
        const v = visit(s.t, dur[i + 1][j + 1], stops[j].win, stops[j].dwell);
        const c = { bad: s.bad + v.bad, t: v.leave, prev: i };
        const mm = m | (1 << j);
        if (better(c, best[mm][j])) best[mm][j] = c;
      }
    }
  let at = -1, fin = null;
  for (let i = 0; i < n; i++) {
    const s = best[N - 1][i];
    if (!s) continue;
    const c = { bad: s.bad, t: s.t + dur[i + 1][end] };
    if (better(c, fin)) { fin = c; at = i; }
  }
  const order = [];
  for (let m = N - 1, i = at; i >= 0; ) { order.unshift(i); const p = best[m][i].prev; m &= ~(1 << i); i = p; }
  return { order, ...schedule(steps(order, stops), dur, depart, end) };
}

// What each extra place would add to a built route, at its cheapest spot. dur also covers the extras, after the end point.
// Returns [{extra, added (drive minutes), finish}], cheapest first; places that are closed or push another stop past closing are left out.
export function detours(order, stops, extras, dur, depart, lock = {}) {
  const n = stops.length, end = n + 1, seq = steps(order, stops), base = schedule(seq, dur, depart, end);
  const from = lock.first != null && n ? 1 : 0, to = lock.last != null && n ? n - 1 : n;
  const out = [];
  extras.forEach((x, k) => {
    let best = null;
    for (let i = from; i <= to; i++) {
      const r = schedule([...seq.slice(0, i), { stop: -1, at: end + 1 + k, win: x.win, dwell: x.dwell }, ...seq.slice(i)], dur, depart, end);
      if (r.missed <= base.missed && (!best || r.finish < best.finish)) best = { extra: k, added: Math.max(0, r.drive - base.drive), finish: r.finish };
    }
    if (best) out.push(best);
  });
  return out.sort((a, b) => a.added - b.added);
}

// What to hand Google Maps for a place: its address, or its coordinates when the address is vague or has no state.
export const mapsPoint = (p) => (p.approx || !/\bFL\b/.test(p.addr) ? `${p.lat},${p.lng}` : p.addr);

// Google Maps directions links, at most 9 points each; each next link starts where the last one ended.
// An empty first point means "from where the phone is".
export function mapsLinks(points, per = 9) {
  const out = [];
  for (let i = 0; i < points.length - 1; i += per - 1) {
    const part = points.slice(i, i + per);
    out.push("https://www.google.com/maps/dir/" + part.map((p) => encodeURIComponent(p).replace(/%20/g, "+")).join("/"));
  }
  return out;
}

// A route as a link ending, to open it on another device: #2026-12-27@09:30~1.0/store-id!f/other-store*45/last-one!l
// ~1.0 = start and end, as positions in the shared places list. Addresses never go in a link.
export const packRoute = ({ day, leave, ends, stops, first, last, mins = {} }) =>
  "#" + [day + (leave ? "@" + leave : "") + (ends ? "~" + ends.join(".") : ""),
    ...stops.map((id) => id + (mins[id] ? "*" + mins[id] : "") + (id === first ? "!f" : id === last ? "!l" : ""))].join("/");
export function unpackRoute(hash) {
  const [head, ...rest] = hash.replace(/^#/, "").split("/");
  const h = head.match(/^(\d{4}-\d\d-\d\d)(?:@(\d\d:\d\d))?(?:~(\d+)\.(\d+))?$/);
  if (!h) return null;
  const r = { day: h[1], leave: h[2] ?? null, ends: h[3] ? [+h[3], +h[4]] : null, stops: [], first: null, last: null, mins: {} };
  for (const s of rest) {
    const m = s.match(/^([\w-]+)(?:\*(\d{1,3}))?(?:!([fl]))?$/);
    if (!m) continue;
    r.stops.push(m[1]);
    if (m[2]) r.mins[m[1]] = +m[2];
    if (m[3]) r[m[3] === "f" ? "first" : "last"] = m[1];
  }
  return r.stops.length ? r : null;
}

export const hhmm = (m) => {
  m = Math.round(m);
  const h = Math.floor(m / 60) % 24, mm = String(m % 60).padStart(2, "0");
  return `${((h + 11) % 12) + 1}:${mm}${h < 12 ? "a" : "p"}`;
};
