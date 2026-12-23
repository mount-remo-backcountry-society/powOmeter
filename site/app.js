/* POW-O-METER station page.
 *
 * Reads the published files in v1/ (and webcams/) and draws the page. No
 * cookies. Visits are counted by GoatCounter (index.html, terms §7): one
 * request per page load. The only other outside requests are the webcams' newest
 * images, loaded from Shames Mountain's own address once the webcams are
 * switched on.
 *
 * Safety rules (design R6):
 *  - every value shows its own age, worked out here in the browser, so a
 *    stopped pipeline still shows as old data; a warning line appears when
 *    the data are late or stale, or processing has stopped;
 *  - only values from the CURRENT site appear under "Now" (latest.json also
 *    holds SD-card-only values from older visits and the old site);
 *  - times are shown as BC time, a FIXED UTC-7 (BC dropped clock changes;
 *    phones with old time-zone data would show America/Vancouver 1 h off
 *    from 2026-11-01). Files stay UTC.
 *
 * Pure functions are in POW (tested by selftest.html); rendering follows.
 */
(function () {
  "use strict";

  // ---- settings ----------------------------------------------------------
  const BC_OFFSET_H = -7;                  // BC time = UTC-7 all year
  const BC_LABEL = "BC time (UTC−7)";
  const FRESH_H = 6;                       // radio sends 7x a day; longest normal gap ~5 h
  const STALE_H = 12;                      // = the no-message alarm (config/monitoring.yaml)
  const BUILD_STALE_H = 3;                 // publish runs every 5 min (GitHub skips some)
  const CHART_DAYS = [1, 3, 7, 30, "season"];   // the range buttons; recent.csv holds 30 days,
                                           // season.csv the season (every 3 h)
  const SEASON_START = [10, 1];            // month, day: config/monitoring.yaml season.start
  const DEFAULT_DAYS = 3;
  const MIN_DEPTH_CM = 15;                // shallower shows as "Under 15 cm": bare-ground readings
                                           // scatter -14 to +7 cm, and thin snow squashes the heather
  const TABLE_HOURS = 24;
  const GAP_H = 6;                         // break a chart line across a longer gap
  const HEALTH_DAYS = 30;                  // Station health charts
  const BATTERY_ALARM_V = 3.5;             // config/monitoring.yaml battery_volts_below (the alarm Issue)
  const HOVER_H = 2;                       // hover: a station's reading within this of the pointer
  const HOVER_KEEP_S = 3;                  // after the finger lifts, the values stay this long
  const DEPTH_SPAN_CM = 20;                // the snow chart's scale is at least this tall (it fits the lines,
                                           // not from zero), so a flat day doesn't magnify sensor noise
  const CHANGE_HOURS = [24, 48, 72];       // depth change under the snow depth (avalanche standard)
  const CHANGE_TOL_H = 3;                  // its start: the reading nearest that time, within this
                                           // (the radio sends about every 3.4 h)
  // When the next satellite message is due (shown in the snow depth box). The station
  // wakes on a hardware timer, about every WAKE_MIN minutes (measured on 469
  // messages, Sep-Dec 2026), and sends when its clock (fixed UTC-8) is in one
  // of SEND_HOURS (firmware transmissionHours), or at the 5th wake without
  // sending. A failed send retries at the next wake. Predicted this way, 97%
  // of messages came within NEXT_WINDOW_MIN of the estimate.
  // UPDATE THESE if the firmware's send hours or the station's timer change.
  const WAKE_MIN = 66.5;
  const SEND_HOURS = [1, 6, 8, 10, 15, 20, 22];
  const STATION_OFFSET_H = -8;
  const SEND_WAKES = 5;
  const NEXT_WINDOW_MIN = 10;
  const REFRESH_MIN = 10;
  const REOPEN_MIN = 2;                    // back on screen after longer than this: refresh
  const CAM_REFRESH_MIN = 5;               // newest webcam image: fetched afresh at most this often
  const CAM_OFF_H = 24;                    // no new webcam image for longer: "the camera may be off"
                                           // (longer than a night, when a camera may rest)
  const CHART_QUALITIES = ["good", "estimate"];   // suspect values are left out of charts
  const ARROW_PX = 22;                     // wind arrows: at least this far apart on the time axis
  const ARROW_STEPS_H = [1, 2, 3, 6, 12, 24, 48];   // hours between arrows: the first that fits
  const CALM_KMH = 1;                      // slower: no arrow (a vane's direction means little)
  // precipitation bars: hours summed into one bar, by the range shown
  // (hourly bars over 7 or 30 days would be thinner than a pixel on a phone)
  const PRECIP_BIN_H = { 1: 1, 3: 1, 7: 6, 30: 24 };
  const STATION = "powometer";
  const BOTTOM = "avcan_58";               // the "Bottom" tab: Shames, bottom of the hill (Ministry station)
  const OWN_NAME = "Shames POW-O-METER";
  // short names with the values while a chart is touched; other stations use their full name
  const SHORT_NAMES = { powometer: "Shames High", avcan_56: "Kasiks High", avcan_57: "Kasiks Low", avcan_58: "Shames Low" };
  const REPO = "https://github.com/mount-remo-backcountry-society/powOmeter";
  const SERIES = ["--series-1", "--series-2", "--series-3", "--series-4"];

  const H = 3600e3;
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const pad = (n) => String(n).padStart(2, "0");

  // ---- pure functions (tested in selftest.html) --------------------------
  const POW = {
    BC_OFFSET_H, FRESH_H, STALE_H, MIN_DEPTH_CM,

    /** CSV text -> array of objects (the published files never quote fields). */
    parseCSV(text) {
      const lines = text.split("\n").filter((l) => l.length);
      if (!lines.length) return [];
      const head = lines[0].split(",");
      return lines.slice(1).map((l) => {
        const v = l.split(",");
        const o = {};
        head.forEach((h, i) => { o[h] = v[i] === undefined ? "" : v[i]; });
        return o;
      });
    },

    ms(iso) { return Date.parse(iso); },

    /** BC-time parts of a UTC instant (ms). */
    bc(ms) {
      const d = new Date(ms + BC_OFFSET_H * H);
      return { dow: DAYS[d.getUTCDay()], day: d.getUTCDate(), mon: MONTHS[d.getUTCMonth()],
               year: d.getUTCFullYear(), hh: pad(d.getUTCHours()), mm: pad(d.getUTCMinutes()) };
    },
    /** "Fri 2 Oct" */
    fmtDay(ms) { const b = POW.bc(ms); return `${b.dow} ${b.day} ${b.mon}`; },
    /** "Fri 2 Oct, 14:05" */
    fmtDateTime(ms) { const b = POW.bc(ms); return `${b.dow} ${b.day} ${b.mon}, ${b.hh}:${b.mm}`; },
    /** "14:05" */
    fmtClock(ms) { const b = POW.bc(ms); return `${b.hh}:${b.mm}`; },
    /** BC times (ms) from a to b, every stepH hours from BC midnight. */
    ticks(a, b, stepH = 24) {
      const off = BC_OFFSET_H * H, step = stepH * H;
      let t = Math.ceil((a + off) / step) * step - off;
      const out = [];
      for (; t <= b; t += step) out.push(t);
      return out;
    },
    /** BC midnights (ms) from a to b. */
    midnights(a, b) { return POW.ticks(a, b, 24); },
    /** Hours between hour labels on the time axis: the first of 1, 3, 6, 12
     *  that leaves at least 22 px per label ("18"), else 24 (none). */
    hourStep(pxPerHour) { return [1, 3, 6, 12].find((s) => s * pxPerHour >= 22) || 24; },
    /** A day's date for the row under the time axis, longest first:
     *  ["Sun 18 Oct", "Sun 18", "Sun"]. */
    dayTexts(ms) { const b = POW.bc(ms); return [`${b.dow} ${b.day} ${b.mon}`, `${b.dow} ${b.day}`, b.dow]; },

    ageHours(iso, nowMs) { return (nowMs - POW.ms(iso)) / H; },
    /** "just now", "40 min ago", "3 h ago", "2 days ago" */
    ageText(hours) {
      if (hours < 0.05) return "just now";
      if (hours < 1) return `${Math.round(hours * 60)} min ago`;
      if (hours < 48) return `${Math.round(hours)} h ago`;
      return `${Math.round(hours / 24)} days ago`;
    },
    /** "fresh" | "late" | "stale" */
    freshness(hours) { return hours <= FRESH_H ? "fresh" : hours <= STALE_H ? "late" : "stale"; },

    /** Snow depth for the chart: below zero shows as 0 (zero is the top of
     *  the heather). Files keep the real value. */
    displayDepth(cm) { return Math.max(0, Math.round(cm)); },
    /** Snow depth for the casual view: "Under 15 cm" below MIN_DEPTH_CM, where
     *  the sensor cannot tell snow from scatter over the heather. "More ->
     *  Detailed readings" shows the measured value. */
    depthText(cm) {
      const v = Math.round(cm);
      return v < MIN_DEPTH_CM ? `Under ${MIN_DEPTH_CM} cm` : `${v} cm`;
    },
    /** Whether the snow chart needs its "can't measure under 15 cm" band:
     *  only while POW-O-METER's line (chart points) dips below MIN_DEPTH_CM
     *  in the time shown. Once every reading shown is deeper, the band only
     *  takes space. */
    shallowBand(points) {
      return (points || []).some((p) => p.y !== null && p.y < MIN_DEPTH_CM);
    },
    fmtTemp(c) { return (c < 0 ? "−" : "") + Math.abs(c).toFixed(1) + " °C"; },
    /** The webcam's newest-image address with a number that changes every
     *  CAM_REFRESH_MIN, so browsers fetch it afresh (Shames' server lets them
     *  keep a copy for an hour), while visitors in the same few minutes still
     *  share one copy. */
    freshUrl(url, nowMs) {
      return url + (url.includes("?") ? "&" : "?") + "t=" + Math.floor(nowMs / (CAM_REFRESH_MIN * 60e3));
    },
    /** A line for a webcam whose newest image is older than CAM_OFF_H, else null. */
    camNote(latestIso, nowMs) {
      if (!latestIso || POW.ageHours(latestIso, nowMs) <= CAM_OFF_H) return null;
      return `No new image since ${POW.fmtDateTime(POW.ms(latestIso))} BC: the camera may be off.`;
    },
    /** A reading's time and age, under its value: "Thu 19 Nov, 11:12 (3 h ago)" */
    readingText(ms, nowMs) {
      return `${POW.fmtDateTime(ms)} (${POW.ageText((nowMs - ms) / H)})`;
    },
    /** When the next message is expected (ms), from the last one's time and
     *  the station clock's offset in minutes (status.json), or null when it is
     *  overdue by more than STALE_H (the warning line says so then). */
    nextMessage(lastIso, clockOffMin, nowMs) {
      const t0 = POW.ms(lastIso);
      if (!lastIso || Number.isNaN(t0)) return null;
      const shift = (STATION_OFFSET_H * 60 + (clockOffMin || 0)) * 60e3;
      let due = false;
      for (let k = 1; ; k++) {
        const t = t0 + k * WAKE_MIN * 60e3;
        if (t - t0 > STALE_H * H) return null;
        const hour = new Date(t + shift).getUTCHours();
        due = due || SEND_HOURS.includes(hour) || k >= SEND_WAKES;   // once due, every later wake retries
        if (due && t + NEXT_WINDOW_MIN * 60e3 >= nowMs) return t;
      }
    },
    /** "Next message about 15:55–16:15" (BC time), with the day if not today. */
    nextText(ms, nowMs) {
      const a = ms - NEXT_WINDOW_MIN * 60e3, b = ms + NEXT_WINDOW_MIN * 60e3;
      const day = POW.fmtDay(a) === POW.fmtDay(nowMs) ? "" : POW.fmtDay(a) + ", ";
      return `Next message about ${day}${POW.fmtClock(a)}–${POW.fmtClock(b)}`;
    },
    /** Hours between wind arrows, so they stay ARROW_PX apart: 1, 2, 3, 6, 12, 24 or 48. */
    arrowStep(pxPerHour) { return ARROW_STEPS_H.find((s) => s * pxPerHour >= ARROW_PX) || ARROW_STEPS_H[ARROW_STEPS_H.length - 1]; },
    /** Whether a reading time (ms) gets a wind arrow: whole BC hours that are
     *  a multiple of stepH (so every station's arrows fall at the same times). */
    arrowAt(ms, stepH) {
      const h = (ms + BC_OFFSET_H * H) / H;
      return Math.abs(h - Math.round(h)) < 0.02 && ((Math.round(h) % stepH) + stepH) % stepH === 0;
    },
    /** Hourly precipitation [{x, y}] (null y = a gap) summed into bars of
     *  stepH hours from BC midnight: [{x, y, n, hours}], n = hours with a reading.
     *  An hourly bar stands at the reading's own time (whether that is the
     *  start or the end of the hour is not verified); longer bars at their middle. */
    precipBins(points, stepH) {
      const off = BC_OFFSET_H * H, step = stepH * H, by = new Map();
      for (const p of points) {
        if (p.y === null) continue;
        const k = Math.floor((p.x + off) / step);
        const b = by.get(k) || { x: stepH === 1 ? p.x : k * step - off + step / 2, sum: 0, n: 0 };
        b.sum += p.y; b.n++;
        by.set(k, b);
      }
      return [...by.values()].sort((a, b) => a.x - b.x)
        .map((b) => ({ x: b.x, y: Math.round(b.sum * 10) / 10, n: b.n, hours: stepH }));
    },
    /** Total precipitation (mm) from fromMs to the newest hourly reading, and
     *  how many hours in that time have no reading: {mm, missing}, or null. */
    precipTotal(points, fromMs) {
      const pts = points.filter((p) => p.y !== null && p.x >= fromMs);
      if (!pts.length) return null;
      const newest = Math.max(...pts.map((p) => p.x));
      const expected = Math.floor((newest - Math.ceil(fromMs / H) * H) / H) + 1;
      const mm = Math.round(pts.reduce((a, p) => a + p.y, 0) * 10) / 10;
      return { mm, missing: Math.max(0, expected - pts.length) };
    },
    /** A precipitation bar's value: "1.2 mm", "3.4 mm in 6 h", "3.4 mm in 4 of 6 h" */
    precipText(p) {
      const mm = `${p.y.toFixed(1)} mm`;
      if (!p.hours || p.hours === 1) return mm;
      return p.n < p.hours ? `${mm} in ${p.n} of ${p.hours} h` : `${mm} in ${p.hours} h`;
    },

    /** 250 -> "WSW" */
    compass(deg) { return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]; },
    /** "Kasiks High (1,435 m)"; parentheses in a site name become a comma */
    stationLabel(name, elev) {
      const n = name.replace(/\s*\((.*)\)\s*$/, ", $1");
      return elev ? `${n} (${Number(elev).toLocaleString("en-CA")} m)` : n;
    },

    /** The current site of a station: the one with no end date. */
    /** Hand probes (probes.json) to draw on the snow chart: the site's, in
     *  the range shown. Snow depth is never compared across sites. */
    probesIn(probes, site, fromMs, toMs) {
      return ((probes && probes.probes) || []).filter((p) => p.site_id === site &&
        POW.ms(p.time_utc) >= fromMs && POW.ms(p.time_utc) <= toMs);
    },
    /** The snow chart's scale [min, max] (cm) from the lowest and highest
     *  value shown (null when none) and the hand probes shown: it fits them,
     *  with room above a probe for its label, is at least DEPTH_SPAN_CM tall
     *  and never goes below zero. Chart.js then rounds it to whole ticks. */
    depthLimits(lo, hi, probes = []) {
      for (const p of probes) {
        lo = lo === null ? p.min_cm : Math.min(lo, p.min_cm);
        hi = hi === null ? p.max_cm + 10 : Math.max(hi, p.max_cm + 10);
      }
      if (lo === null || hi === null) return [0, DEPTH_SPAN_CM];
      if (hi - lo < DEPTH_SPAN_CM) { const mid = (lo + hi) / 2; lo = mid - DEPTH_SPAN_CM / 2; hi = mid + DEPTH_SPAN_CM / 2; }
      if (lo < 0) { hi -= lo; lo = 0; }
      return [lo, hi];
    },
    /** A probe's label on the chart: "probe 80 cm" or "3 probes 72–85 cm". */
    probeText(p) {
      const n = p.depths_cm.length;
      return n === 1 ? `probe ${p.median_cm} cm` : p.min_cm === p.max_cm ? `${n} probes ${p.median_cm} cm`
        : `${n} probes ${p.min_cm}–${p.max_cm} cm`;
    },

    currentSite(sites, station = STATION) {
      const s = (sites.sites || []).find((x) => x.station === station && !x.until_utc);
      return s ? s.id : null;
    },

    /** A value from latest.json for the "Now" tiles, or null. Only values
     *  from the current site; older than STALE_H they are marked stale. */
    nowValue(latest, variable, site, nowMs) {
      const v = latest && latest.values && latest.values[variable];
      if (!v || v.value === null || v.site_id !== site) return null;
      const age = POW.ageHours(v.time_utc, nowMs);
      return { value: v.value, ms: POW.ms(v.time_utc), age, state: POW.freshness(age),
               quality: v.quality, approval: v.approval };
    },

    /** Readings of the current site in [fromMs, toMs], grouped by time,
     *  newest first: [{ms, snow_depth, air_temperature, relative_humidity, rows}] */
    readings(rows, site, fromMs, toMs) {
      const by = new Map();
      for (const r of rows) {
        if (r.site_id !== site || r.station_id !== STATION) continue;
        const t = POW.ms(r.time_utc);
        if (t < fromMs || t > toMs) continue;
        if (!by.has(t)) by.set(t, { ms: t, rows: [] });
        const e = by.get(t);
        e.rows.push(r);
        if (r.value !== "" && (r.variable !== "snow_depth" || r.statistic === "median")) e[r.variable] = Number(r.value);
      }
      return [...by.values()].filter((e) => e.snow_depth !== undefined || e.air_temperature !== undefined)
        .sort((a, b) => b.ms - a.ms);
    },

    /** Chart series per station: {station: [{x, y}]}. A null point breaks the
     *  line across gaps longer than GAP_H and where the site changes (snow
     *  depth is never joined across sites). POW-O-METER's snow depth uses
     *  the median of the burst. */
    series(rows, variable, fromMs, opts = {}) {
      const out = {}, lastSite = {};
      const sorted = rows.filter((r) => r.variable === variable && r.value !== "" &&
          CHART_QUALITIES.includes(r.quality) && POW.ms(r.time_utc) >= fromMs &&
          !(r.station_id === STATION && variable === "snow_depth" && r.statistic !== "median"))
        .sort((a, b) => POW.ms(a.time_utc) - POW.ms(b.time_utc));
      for (const r of sorted) {
        const k = r.station_id, x = POW.ms(r.time_utc);
        let y = Number(r.value);
        if (opts.transform) y = opts.transform(y);
        const s = (out[k] = out[k] || []);
        if (s.length && (x - s[s.length - 1].x > GAP_H * H || lastSite[k] !== r.site_id)) s.push({ x: x - 1, y: null });
        lastSite[k] = r.site_id;
        s.push({ x, y });
      }
      return out;
    },

    /** BC midnight (ms) of the season start (SEASON_START) on or before nowMs. */
    seasonStart(nowMs) {
      const d = new Date(nowMs + BC_OFFSET_H * H);
      const [m, day] = SEASON_START;
      let y = d.getUTCFullYear();
      if (Date.UTC(y, m - 1, day) > d.getTime()) y -= 1;
      return Date.UTC(y, m - 1, day) - BC_OFFSET_H * H;
    },

    /** health.csv battery levels from `fromMs` on, as the voltage range each
     *  level stands for: {low, high}, each [{x, y}] (V), drawn as a band.
     *  Level 0 = below 3.4 V (drawn 3.3-3.4), 1 = 3.4-3.5 V ... 9 = 4.2 V or
     *  more (drawn 4.2-4.3). Gaps as in series(). */
    batteryBand(rows, fromMs) {
      const levels = POW.series(rows, "battery_level", fromMs)[STATION] || [];
      const v = (y) => Math.round(y * 10) / 10;
      return {
        low: levels.map((p) => ({ x: p.x, y: p.y === null ? null : v(p.y === 0 ? 3.3 : 3.3 + 0.1 * p.y) })),
        high: levels.map((p) => ({ x: p.x, y: p.y === null ? null : v(p.y >= 9 ? 4.3 : 3.4 + 0.1 * p.y) })),
      };
    },

    /** Newest reading of a nearby station's variable, in the shape of nowValue,
     *  or null. Suspect values are left out, as in the charts. */
    nearbyNow(rows, station, site, variable, nowMs) {
      let v = null;
      for (const r of rows) {
        if (r.station_id !== station || r.site_id !== site || r.variable !== variable || r.value === "" ||
            !CHART_QUALITIES.includes(r.quality)) continue;
        if (!v || POW.ms(r.time_utc) > POW.ms(v.time_utc)) v = r;
      }
      if (!v) return null;
      const age = POW.ageHours(v.time_utc, nowMs);
      return { value: Number(v.value), ms: POW.ms(v.time_utc), age, state: POW.freshness(age),
               quality: v.quality, approval: v.approval };
    },
    /** Where the wind comes from ("NNE"), or "" when it is calm or the
     *  direction is from another time than the speed (both from nearbyNow). */
    windFrom(speed, dir) {
      return speed && dir && dir.ms === speed.ms && speed.value >= CALM_KMH ? POW.compass(dir.value) : "";
    },

    /** Change in a station's snow depth (cm) over `hours` up to its newest
     *  reading at the site, or null: when no reading lies within CHANGE_TOL_H
     *  of the start, or either end of POW-O-METER's is under MIN_DEPTH_CM (not
     *  a depth yet; nearby stations have no such limit, below zero counts as 0).
     *  A change in depth, not new snow: new snow settles, and wind moves it. */
    depthChange(rows, site, hours, station = STATION) {
      const own = station === STATION, statistic = own ? "median" : "point";
      const pts = rows.filter((r) => r.station_id === station && r.site_id === site && r.variable === "snow_depth" &&
          r.statistic === statistic && r.value !== "" && CHART_QUALITIES.includes(r.quality))
        .map((r) => ({ ms: POW.ms(r.time_utc), cm: Number(r.value) }));
      if (!pts.length) return null;
      const end = pts.reduce((a, p) => (p.ms > a.ms ? p : a));
      const t = end.ms - hours * H;
      const start = pts.reduce((a, p) => (Math.abs(p.ms - t) < Math.abs(a.ms - t) ? p : a));
      if (Math.abs(start.ms - t) > CHANGE_TOL_H * H) return null;
      if (own && (Math.round(start.cm) < MIN_DEPTH_CM || Math.round(end.cm) < MIN_DEPTH_CM)) return null;
      return POW.displayDepth(end.cm) - POW.displayDepth(start.cm);
    },
    /** "+18 cm", "−5 cm", "0 cm"; "–" for no value */
    changeText(cm) {
      if (cm === null || cm === undefined) return "–";
      return (cm > 0 ? "+" : cm < 0 ? "−" : "") + Math.abs(cm) + " cm";
    },

    /** For hovering: in each series, the index of the point nearest to x
     *  (within maxH hours), or -1. */
    nearestEach(seriesList, x, maxH = HOVER_H) {
      return seriesList.map((data) => {
        let best = -1, bd = Infinity;
        for (let i = 0; i < data.length; i++) {
          if (data[i].y === null) continue;
          const d = Math.abs(data[i].x - x);
          if (d < bd) { bd = d; best = i; }
        }
        return bd <= maxH * H ? best : -1;
      });
    },

    /** Plain-words label for a reading's labels. */
    labelText(r) {
      const parts = [];
      parts.push(r.approval === "approved" ? "Approved" : "Provisional");
      if (r.quality && r.quality !== "good") parts.push(r.quality);
      if (r.qualifiers) parts.push(r.qualifiers.split(";").join(", "));
      return parts.join(" · ");
    },

    /** Battery level text from status.json. */
    batteryText(st) {
      if (st.battery_bucket === null || st.battery_bucket === undefined) return "unknown";
      const up = st.battery_bucket_upper_v;
      if (st.battery_bucket === 0) return "below 3.4 V (level 0)";
      if (up === null || up === undefined) return `4.2 V or more (level ${st.battery_bucket})`;
      return `${(up - 0.1).toFixed(1)}–${up.toFixed(1)} V (level ${st.battery_bucket})`;
    },
  };
  window.POW = POW;

  // ---- rendering -----------------------------------------------------------
  if (!document.getElementById("app")) return;          // selftest.html loads only the functions

  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else e.setAttribute(k, v);
    }
    for (const k of kids) if (k !== null && k !== undefined) e.append(k);
    return e;
  };
  const link = (href, text) => el("a", { href, text, target: "_blank", rel: "noopener" });
  const getJSON = (u) => fetch(u, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(u); return r.json(); });
  const getText = (u) => fetch(u, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(u); return r.text(); });
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const store = {          // remembers the ticked stations and the time range, in this browser only
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };

  const state = { latest: null, status: null, sites: null, recent: [], site: null,
                  near: { stations: {} }, nearRows: [], probes: null, webcams: null, stations: [], hidden: new Set(),
                  charts: {}, days: DEFAULT_DAYS, fetchedMs: null, camLive: [],
                  season: [], seasonMs: null, tab: "top" };

  // -- stations: POW-O-METER plus the published nearby stations ------------
  function stationList() {
    const sites = state.sites.sites || [], stations = state.sites.stations || [];
    const siteOf = (sid) => sites.find((s) => s.station === sid && !s.until_utc) || {};
    const ids = [STATION, ...Object.keys(state.near.stations || {}).sort()];
    return ids.map((sid, i) => {
      const site = siteOf(sid), st = stations.find((s) => s.id === sid) || {};
      const name = sid === STATION ? OWN_NAME : site.name || st.name || sid;
      return { id: sid, label: POW.stationLabel(name, site.elevation_m), short: SHORT_NAMES[sid] || POW.stationLabel(name),
               elev: site.elevation_m,
               color: css(SERIES[i % SERIES.length]), operator: st.operator, licence: st.licence };
    }).sort((a, b) => (b.elev || 0) - (a.elev || 0));
  }

  // -- warning line (only when something is wrong) --
  function renderBanner(now) {
    const b = $("banner");
    const st = state.status.stations[STATION];
    const lastObs = st.last_observation_utc;
    const built = POW.ageHours(state.status.built_utc, now);
    const age = lastObs ? POW.ageHours(lastObs, now) : Infinity;
    const f = POW.freshness(age);
    b.replaceChildren();
    b.hidden = false;
    if (built > BUILD_STALE_H) {
      b.className = "banner stale";
      b.append(el("strong", { text: "The data processing has stopped. " }),
        `These files were built ${POW.ageText(built)}, so everything below may be older than it looks.`);
    } else if (f === "stale") {
      b.className = "banner stale";
      b.append(el("strong", { text: "No recent data from POW-O-METER: don’t rely on its values." }));
    } else if (f === "late") {
      b.className = "banner late";
      b.append(el("strong", { text: "POW-O-METER is later than usual. " }),
        "The station sends 7 times a day, so this may only be a delay.");
    } else {
      b.hidden = true;
    }
  }

  // -- Now tiles: the value and its time. The snow depth always shows its
  //    time; temperature and humidity only when theirs is a different one
  //    (as when falling snow blocks the snow sensor) --
  function tile(box, into, label, v, fmt, showTime, now) {
    const t = $(into);
    t.replaceChildren();
    $(box).className = "tile" + (v ? " " + v.state : "");
    t.append(el("div", { class: "tile-label", text: label }));
    if (!v) {
      t.append(el("div", { class: "tile-value", text: "–" }), el("div", { class: "tile-age", text: "no current reading" }));
      return;
    }
    t.append(el("div", { class: "tile-value", text: fmt(v.value) }));
    if (showTime) {
      t.append(el("div", { class: "tile-age", text: POW.readingText(v.ms, now) +
        (v.state === "stale" ? " · not current" : v.state === "late" ? " · older than usual" : "") }));
    }
  }
  // under the snow depth: its change over 24, 48 and 72 h (not with old data, nor before there is snow)
  function depthChanges(v, rows, site, station) {
    $("now-depth-change").replaceChildren();
    if (!v || v.state === "stale") return;
    const ch = CHANGE_HOURS.map((h) => [h, POW.depthChange(rows, site, h, station)]);
    if (ch.every(([, cm]) => cm === null)) return;
    $("now-depth-change").append(el("div", { class: "tile-change" },
      el("div", { class: "tile-label", text: "Depth change" }),
      el("div", { class: "changes" }, ...ch.map(([h, cm]) => el("div", {},
        el("div", { class: "tile-age", text: `${h} h` }), el("div", { class: "change-value", text: POW.changeText(cm) }))))));
  }
  // -- tabs above the boxes: POW-O-METER ("Top") or Shames bottom of the hill.
  //    Only while the Ministry station is published; the page opens on Top. --
  function renderTabs() {
    const top = state.stations.find((s) => s.id === STATION), bottom = state.stations.find((s) => s.id === BOTTOM);
    $("now-tabs").hidden = !bottom;
    if (!bottom) state.tab = "top";
    const name = (word, s) => POW.stationLabel(word, s && s.elev);
    $("tab-top").textContent = name("Top", top);
    $("tab-bottom").textContent = name("Bottom", bottom);
    for (const t of document.querySelectorAll("#now-tabs button")) {
      const on = t.dataset.tab === state.tab;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
    }
    const panel = $("now-panel");
    for (const [k, v] of [["role", "tabpanel"], ["aria-labelledby", `tab-${state.tab}`]]) {
      if (bottom) panel.setAttribute(k, v); else panel.removeAttribute(k);
    }
    $("bottom-credit").textContent = (bottom && bottom.licence) || "";
    $("bottom-credit").hidden = state.tab !== "bottom";
  }
  function showTab(tab) {
    state.tab = tab;
    if (!state.status) return;
    const now = Date.now();
    renderTabs();
    renderTiles(now);
    renderUpdated(now);
  }
  function renderBottomTiles(now) {
    const site = POW.currentSite(state.sites, BOTTOM);
    const get = (variable) => POW.nearbyNow(state.nearRows, BOTTOM, site, variable, now);
    const depth = get("snow_depth"), temp = get("air_temperature"), wind = get("wind_speed");
    const own = (v) => !!v && (!depth || v.ms !== depth.ms);
    tile("now-depth", "now-depth-value", "Snow depth", depth, (v) => `${POW.displayDepth(v)} cm`, true, now);
    depthChanges(depth, state.nearRows, site, BOTTOM);
    tile("now-temp", "now-temp", "Air temperature", temp, POW.fmtTemp, own(temp), now);
    // the station has no humidity sensor: its wind instead
    tile("now-rh", "now-rh", "Wind", wind, (v) => `${Math.round(v)} km/h`, own(wind), now);
    const from = POW.windFrom(wind, get("wind_from_direction"));
    if (from) $("now-rh").append(el("div", { class: "tile-age", text: `from ${from}` }));
  }

  function renderTiles(now) {
    const depth = POW.nowValue(state.latest, "snow_depth", state.site, now);
    const temp = POW.nowValue(state.latest, "air_temperature", state.site, now);
    const rh = POW.nowValue(state.latest, "relative_humidity", state.site, now);
    const times = [depth, temp, rh].filter(Boolean).map((v) => v.ms);
    state.readingMs = times.length ? Math.max(...times) : null;
    if (state.tab === "bottom") { renderBottomTiles(now); return; }
    tile("now-depth", "now-depth-value", "Snow depth", depth, POW.depthText, true, now);
    depthChanges(depth, state.recent, state.site, STATION);
    const own = (v) => !!v && (!depth || v.ms !== depth.ms);
    tile("now-temp", "now-temp", "Air temperature", temp, POW.fmtTemp, own(temp), now);
    tile("now-rh", "now-rh", "Humidity", rh, (v) => `${Math.round(v)}%`, own(rh), now);
  }

  // -- station tick-boxes (one row above the charts, for all charts) --
  function renderPicker() {
    const box = $("station-picker");
    box.replaceChildren();
    box.hidden = state.stations.length < 2;
    for (const s of state.stations) {
      const cb = el("input", { type: "checkbox", value: s.id });
      cb.checked = !state.hidden.has(s.id);
      cb.addEventListener("change", () => {
        if (cb.checked) state.hidden.delete(s.id); else state.hidden.add(s.id);
        store.set("powometer.hidden", [...state.hidden]);
        renderCharts(Date.now());
      });
      const key = el("span", { class: "key line" }); key.style.background = s.color;
      box.append(el("label", { class: "pick" }, cb, key, s.label));
    }
  }

  // -- charts --
  // fmt: the value in the title line while a chart is touched (the unit is in the title);
  // widest: the widest value a station may show there, to keep room for it (fitHead)
  const CHARTS = [
    // "under 15 cm" is about POW-O-METER's sensor over the heather; other stations show their value
    { id: "chart-depth", variable: "snow_depth", fmt: (v) => `${v} cm`,
      ownFmt: (v) => (v < MIN_DEPTH_CM ? `under ${MIN_DEPTH_CM} cm` : `${v} cm`), axis: (v) => `${v}`,
      widest: (sid) => (sid === STATION ? `under ${MIN_DEPTH_CM} cm` : "888 cm"),
      transform: POW.displayDepth, fitDepth: true, shallow: true, probes: true },
    { id: "chart-temp", variable: "air_temperature", fmt: (v) => (v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + "°",
      axis: (v) => `${v}°`, widest: () => "−88.8°", freezing: true },
    { id: "chart-wind", variable: "wind_speed", fmt: (v) => `${Math.round(v)} km/h`, axis: (v) => `${v}`,
      widest: () => "88 km/h WSW", y: { min: 0, suggestedMax: 20 }, direction: true },
    // bars: hourly amounts, summed over longer times for 7 and 30 days (PRECIP_BIN_H)
    { id: "chart-precip", variable: "precipitation_amount", fmt: (v, p) => POW.precipText(p), axis: (v) => `${v}`,
      widest: () => "88.8 mm in 23 of 24 h", y: { min: 0, suggestedMax: 2 }, bars: true },
    { id: "chart-rh", variable: "relative_humidity", fmt: (v) => `${Math.round(v)}%`, axis: (v) => `${v}%`,
      widest: () => "100%", y: { min: 0, max: 100 } },
  ];

  // The title line keeps the height the values need while a chart is touched
  // (two rows for four stations on a phone), so the charts below never jump
  // under the finger. At rest the title sits at the bottom of that space.
  function fitHead(def, chart) {
    const head = $(def.id + "-head");
    head.style.minHeight = "";
    head.replaceChildren(...chart.data.datasets.filter((d, i) => chart.isDatasetVisible(i))
      .map((ds) => chart.$readout(ds, null, def.widest(ds.station))));
    head.style.minHeight = head.offsetHeight + "px";
    head.textContent = head.dataset.title;
  }

  // Touching or pointing at a chart: every chart's title line shows, for each
  // station, the reading nearest that time, with a hairline at the time and
  // the time itself on the time axis. Nothing covers the plot (no callouts).
  function showAt(x) {
    for (const def of CHARTS) {
      const chart = state.charts[def.id], head = $(def.id + "-head");
      if (!chart) continue;
      chart.$hoverX = x;
      const reach = Math.max(HOVER_H, (chart.$binH || 0) / 2);    // a bar answers over its whole width
      const idx = x === null ? [] : POW.nearestEach(chart.data.datasets.map((d, i) => chart.isDatasetVisible(i) ? d.data : []), x, reach);
      chart.setActiveElements(idx.map((index, datasetIndex) => ({ datasetIndex, index })).filter((a) => a.index >= 0));
      chart.update("none");
      head.classList.toggle("reading", x !== null);
      if (x === null) { head.textContent = head.dataset.title; continue; }
      const items = idx.map((index, i) => (index < 0 ? null : chart.$readout(chart.data.datasets[i], chart.data.datasets[i].data[index])))
        .filter(Boolean);
      head.replaceChildren(...(items.length ? items : [el("span", { class: "muted", text: "no reading at this time" })]));
    }
  }
  // Pointer events cover mouse and touch alike. A sideways drag reads the
  // values; up and down scrolls the page (touch-action in style.css), which
  // cancels the reading. Lifting the finger keeps the values HOVER_KEEP_S.
  function listenCharts() {
    let next = null, frame = 0, keep = 0;
    const show = (x) => {
      clearTimeout(keep);
      next = x;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; showAt(next); });
    };
    for (const def of CHARTS) {
      const canvas = $(def.id);
      const at = (e) => {
        const chart = state.charts[def.id];
        if (!chart) return null;
        const { left, right } = chart.chartArea;
        return e.offsetX < left || e.offsetX > right ? null : chart.scales.x.getValueForPixel(e.offsetX);
      };
      canvas.addEventListener("pointerdown", (e) => show(at(e)));
      canvas.addEventListener("pointermove", (e) => show(at(e)));
      canvas.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") show(null); });
      canvas.addEventListener("pointercancel", () => show(null));
      canvas.addEventListener("pointerup", (e) => {
        if (e.pointerType !== "mouse") keep = setTimeout(() => show(null), HOVER_KEEP_S * 1000);
      });
    }
  }
  // a vertical hairline at the hovered time, with the time over the time axis
  const crosshair = {
    id: "crosshair",
    afterDraw(chart) {
      if (chart.$hoverX === null || chart.$hoverX === undefined) return;
      const x = chart.scales.x.getPixelForValue(chart.$hoverX), { top, bottom, left, right } = chart.chartArea;
      if (x < left || x > right) return;
      const c = chart.ctx;
      c.save(); c.strokeStyle = css("--axis"); c.lineWidth = 1;
      c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke();
      const text = POW.fmtDateTime(chart.$hoverX);
      c.font = "600 11px system-ui, sans-serif";
      const w = c.measureText(text).width + 10, py = bottom + 2, h = 18;
      const px = Math.min(Math.max(x - w / 2, left), right - w);
      c.fillStyle = css("--surface-1");               // the axis shows only this time meanwhile,
      c.fillRect(left - 2, py, chart.width, chart.height - py);   // keeping the "0" of the other axis
      c.fillRect(0, bottom + 8, left, chart.height);
      c.fillStyle = css("--surface-2");
      c.beginPath();
      if (c.roundRect) c.roundRect(px, py, w, h, 4); else c.rect(px, py, w, h);
      c.fill(); c.stroke();
      c.fillStyle = css("--text-primary"); c.textBaseline = "middle";
      c.fillText(text, px + 5, py + h / 2 + 0.5);
      c.restore();
    },
  };
  // a bold line at 0 degC (under the data lines)
  const freezing = {
    id: "freezing",
    beforeDatasetsDraw(chart, _args, opts) {
      if (!opts.on) return;
      const y = chart.scales.y, { left, right } = chart.chartArea;
      if (y.min > 0 || y.max < 0) return;
      const py = y.getPixelForValue(0), c = chart.ctx;
      c.save(); c.strokeStyle = css("--text-muted"); c.lineWidth = 2;
      c.beginPath(); c.moveTo(left, py); c.lineTo(right, py); c.stroke(); c.restore();
    },
  };

  // wind chart: an arrow on each station's line every few hours (ARROW_PX
  // apart), pointing the way the wind blows; none in a calm
  const arrows = {
    id: "arrows",
    afterDatasetsDraw(chart, _args, opts) {
      if (!opts.on || !chart.$dirs) return;
      const x = chart.scales.x, { left, right, top, bottom } = chart.chartArea, c = chart.ctx;
      const step = POW.arrowStep(x.getPixelForValue(x.min + H) - x.getPixelForValue(x.min));
      const halo = css("--surface-1"), L = 14, head = 5.5, wing = 3.5;
      c.save();
      c.lineCap = "round"; c.lineJoin = "round";
      chart.data.datasets.forEach((ds, i) => {
        if (!chart.isDatasetVisible(i)) return;
        const meta = chart.getDatasetMeta(i);
        ds.data.forEach((p, j) => {
          if (p.y === null || p.y < CALM_KMH || !POW.arrowAt(p.x, step)) return;
          const from = chart.$dirs.get(`${ds.station}|${p.x}`), pt = meta.data[j];
          if (from === undefined || !pt || pt.x < left || pt.x > right || pt.y < top || pt.y > bottom) return;
          const b = (from + 180) * Math.PI / 180, dx = Math.sin(b), dy = -Math.cos(b);   // downwind; screen y points down
          const tx = pt.x + dx * L / 2, ty = pt.y + dy * L / 2;                          // the tip
          const hx = tx - dx * head, hy = ty - dy * head;                                // the base of the head
          const shape = () => {
            c.beginPath(); c.moveTo(pt.x - dx * L / 2, pt.y - dy * L / 2); c.lineTo(hx, hy); c.stroke();
            c.beginPath(); c.moveTo(tx, ty); c.lineTo(hx - dy * wing, hy + dx * wing); c.lineTo(hx + dy * wing, hy - dx * wing);
            c.closePath(); c.fill(); c.stroke();
          };
          c.strokeStyle = c.fillStyle = halo; c.lineWidth = 4; shape();          // a halo, to stand off the line
          c.strokeStyle = c.fillStyle = ds.borderColor; c.lineWidth = 1.6; shape();
        });
      });
      c.restore();
    },
  };

  // snow chart: a shaded band below MIN_DEPTH_CM, where POW-O-METER's readings are not snow depth yet
  const shallow = {
    id: "shallow",
    beforeDatasetsDraw(chart, _args, opts) {
      if (!opts.on || chart.scales.y.min >= MIN_DEPTH_CM) return;   // the scale starts above the band
      const y = chart.scales.y, { left, right } = chart.chartArea;
      const top = y.getPixelForValue(MIN_DEPTH_CM), bottom = y.getPixelForValue(Math.max(0, y.min)), c = chart.ctx;
      c.save();
      c.fillStyle = css("--grid");
      c.fillRect(left, top, right - left, bottom - top);
      c.fillStyle = css("--text-muted"); c.font = "11px system-ui, sans-serif";
      const inside = bottom - top >= 20;            // a thin band (tall scale) gets its label above it
      c.textBaseline = inside ? "top" : "bottom";
      c.fillText(`POW-O-METER can’t measure under ${MIN_DEPTH_CM} cm`, left + 6, inside ? top + 4 : top - 3);
      c.restore();
    },
  };

  // snow chart: depth probed by hand near the station (probes.json), a hollow
  // diamond at the median with a bar from the lowest to the highest probe and
  // a label, so a phone shows it without touching
  const probes = {
    id: "probes",
    afterDatasetsDraw(chart, _args, opts) {
      if (!opts.list || !opts.list.length) return;
      const x = chart.scales.x, y = chart.scales.y, { left, right, top } = chart.chartArea, c = chart.ctx;
      c.save();
      c.font = "11px system-ui, sans-serif"; c.textBaseline = "middle";
      for (const p of opts.list) {
        const px = x.getPixelForValue(POW.ms(p.time_utc)), py = y.getPixelForValue(p.median_cm), r = 5;
        if (px < left || px > right) continue;
        c.strokeStyle = css("--text-primary"); c.lineWidth = 1.5;
        if (p.min_cm !== p.max_cm) {
          c.beginPath(); c.moveTo(px, y.getPixelForValue(p.min_cm)); c.lineTo(px, y.getPixelForValue(p.max_cm)); c.stroke();
        }
        c.fillStyle = css("--surface-1");
        c.beginPath(); c.moveTo(px, py - r); c.lineTo(px + r, py); c.lineTo(px, py + r); c.lineTo(px - r, py); c.closePath();
        c.fill(); c.stroke();
        const text = POW.probeText(p), w = c.measureText(text).width;
        const tx = px + r + 4 + w <= right ? px + r + 4 : px - r - 4 - w;   // left of it near the right edge
        const ty = Math.max(top + 7, y.getPixelForValue(p.max_cm) - 9);
        c.fillStyle = css("--surface-1"); c.globalAlpha = 0.8; c.fillRect(tx - 2, ty - 7, w + 4, 14); c.globalAlpha = 1;
        c.fillStyle = css("--text-primary"); c.fillText(text, tx, ty);
      }
      c.restore();
    },
  };

  // Time axis, by range:
  //  - up to 3 days: hours in a top row (every 1, 3, 6 or 12 h, as many as
  //    fit), a short mark every hour (every 3 h when closer than 8 px), and
  //    the date in a row under them;
  //  - 7 days: only the date row;
  //  - 30 days: a date ("20 Sep") at every 7th midnight or so (as many as
  //    fit, about 70 px each, the newest kept).
  // Midnights get a thicker, darker grid line up to 7 days.
  const HOURS_MAX_DAYS = 3, DAY_ROW_MAX_DAYS = 7;
  function labelled(chart, i, n) {
    const step = Math.ceil(70 / (chart.width / Math.max(1, n)));
    return (n - 1 - i) % step === 0;
  }
  function pxPerHour(chart, days) {
    const width = chart.chartArea ? chart.chartArea.width : chart.width - 50;   // before the first layout
    return width / (days * 24);
  }
  const isMidnight = (ms) => POW.bc(ms).hh === "00";
  const hourOf = (ms) => Number(POW.bc(ms).hh);
  const hourLabelled = (chart, ms, days) => hourOf(ms) % POW.hourStep(pxPerHour(chart, days)) === 0;   // midnight: "00"
  const hourMarked = (chart, ms, days) => hourOf(ms) % (pxPerHour(chart, days) >= 8 ? 1 : 3) === 0;

  // the date row under the time axis: each day's date centred in its part of
  // the chart. Whole days all get the same form, the longest that fits them
  // ("Sun 18 Oct", "Sun 18", "Sun"); a part day at either end may be shorter,
  // or left out
  const dayRow = {
    id: "dayRow",
    afterDraw(chart, _args, opts) {
      if (!opts.on) return;
      const x = chart.scales.x, { left, right } = chart.chartArea, c = chart.ctx, f = Chart.defaults.font;
      c.save();
      c.font = `${f.size}px ${f.family}`; c.fillStyle = css("--text-muted");
      c.textAlign = "center"; c.textBaseline = "bottom";
      const spans = POW.midnights(x.min - 24 * H, x.max).map((m) => ({ m,
        a: Math.max(left, x.getPixelForValue(m)), b: Math.min(right, x.getPixelForValue(m + 24 * H)),
        whole: m >= x.min && m + 24 * H <= x.max }));
      const fits = (s, t) => c.measureText(t).width + 8 <= s.b - s.a;
      const forms = [0, 1, 2], whole = spans.filter((s) => s.whole);
      const form = forms.find((k) => whole.every((s) => fits(s, POW.dayTexts(s.m)[k])));
      for (const s of spans) {
        if (form === undefined) break;
        const texts = POW.dayTexts(s.m).slice(form);
        const text = s.whole ? texts[0] : texts.find((t) => fits(s, t));
        if (text && fits(s, text)) c.fillText(text, (s.a + s.b) / 2, x.bottom - 1);
      }
      c.restore();
    },
  };

  // hand probes on the snow chart: only while POW-O-METER's line is shown (they are taken around it)
  function handProbes(def, from, to) {
    return def.probes && !state.hidden.has(STATION) ? POW.probesIn(state.probes, state.site, from, to) : [];
  }

  function chartOptions(def, min, max, days, band, season = false) {
    const muted = css("--text-muted"), grid = css("--grid"), axisLine = css("--axis"), midnight = css("--midnight");
    const hand = handProbes(def, min, max);
    // snow depth: the scale fits the lines shown and the probes (POW.depthLimits), not from zero
    const fit = def.fitDepth ? { afterDataLimits: (s) => {
      const vis = s.chart.getSortedVisibleDatasetMetas().length > 0;
      [s.min, s.max] = POW.depthLimits(vis ? s.min : null, vis ? s.max : null, hand);
    } } : {};
    return {
      animation: false, parsing: false, normalized: true, maintainAspectRatio: false,
      events: [],                                 // the page handles the pointer itself (listenCharts)
      // a turned phone fits more values in a row (not while the chart is still being made)
      onResize: (chart) => { if (chart.$readout) fitHead(def, chart); },
      scales: {
        x: { type: "linear", min, max,
             afterBuildTicks: (ax) => {
               ax.ticks = POW.ticks(min, max, days <= HOURS_MAX_DAYS ? 1 : 24).map((value) => ({ value }));
             },
             ticks: { color: muted, maxRotation: 0, autoSkip: false,
                      callback(v, i, ticks) {
                        // two lines up to 3 days (the second is the date row), one for 7 days
                        if (days <= HOURS_MAX_DAYS) return [hourLabelled(this.chart, v, days) ? POW.bc(v).hh : "", ""];
                        if (days <= DAY_ROW_MAX_DAYS) return "";
                        if (!labelled(this.chart, i, ticks.length)) return "";
                        const b = POW.bc(v);
                        return `${b.day} ${b.mon}`;
                      } },
             grid: { color: (ctx) => {
                       if (!ctx.tick) return grid;
                       const v = ctx.tick.value;
                       if (days <= DAY_ROW_MAX_DAYS) return isMidnight(v) ? midnight : days <= HOURS_MAX_DAYS && hourLabelled(ctx.chart, v, days) ? grid : "transparent";
                       return labelled(ctx.chart, ctx.index, ctx.chart.scales.x.ticks.length) ? grid : "transparent";
                     },
                     lineWidth: (ctx) => (ctx.tick && days <= DAY_ROW_MAX_DAYS && isMidnight(ctx.tick.value) ? 2 : 1),
                     // short marks between the hours up to 3 days (every midnight beyond)
                     tickColor: (ctx) => (!ctx.tick || isMidnight(ctx.tick.value) ||
                       (days <= HOURS_MAX_DAYS && hourMarked(ctx.chart, ctx.tick.value, days)) ? axisLine : "transparent"),
                     tickLength: 4 },
             border: { color: axisLine } },
        // temperature: the 0° label in bold, like its line (freezing)
        y: { ticks: { color: def.freezing ? (ctx) => (ctx.tick && ctx.tick.value === 0 ? css("--text-primary") : muted) : muted,
                      font: def.freezing ? (ctx) => (ctx.tick && ctx.tick.value === 0 ? { weight: "bold" } : undefined) : undefined,
                      callback: def.axis, maxTicksLimit: 5 }, grid: { color: grid },
             border: { display: false }, ...(def.y || {}), ...fit },
      },
      plugins: {
        legend: { display: false },
        freezing: { on: !!def.freezing },
        shallow: { on: !!def.shallow && band },
        probes: { list: hand },
        arrows: { on: !!def.direction && !season },        // too many to read over a season
        dayRow: { on: days <= DAY_ROW_MAX_DAYS },
        tooltip: { enabled: false },
      },
      elements: { point: { radius: 0, hoverRadius: 4 },
                  line: { borderWidth: 2, tension: 0, borderJoinStyle: "round", borderCapStyle: "round" } },
      spanGaps: false,
    };
  }

  // -- time range buttons: one choice for all charts, remembered in this browser --
  function renderRange() {
    for (const b of document.querySelectorAll("#range button")) {
      b.setAttribute("aria-pressed", String(rangeOf(b) === state.days));
    }
    const start = POW.bc(POW.seasonStart(Date.now()));
    $("charts-heading").textContent = state.days === "season" ? `This season (since ${start.day} ${start.mon})`
      : state.days === 1 ? "Last 24 hours" : `Last ${state.days} days`;
  }

  const rangeOf = (button) => (button.dataset.days === "season" ? "season" : Number(button.dataset.days));

  // season.csv: fetched when the Season range is chosen, once per data refresh
  async function loadSeason() {
    if (state.seasonMs === state.fetchedMs) return;
    state.season = POW.parseCSV(await getText("v1/season.csv"));
    state.seasonMs = state.fetchedMs;
  }

  function renderCharts(now) {
    const season = state.days === "season";
    if (season && state.seasonMs !== state.fetchedMs) {
      loadSeason().then(() => renderCharts(Date.now()), () => {
        state.days = 30;                        // no season file: fall back to 30 days
        renderRange();
        renderCharts(Date.now());
      });
      return;
    }
    const from = season ? POW.seasonStart(now) : now - state.days * 24 * H;
    const days = (now - from) / (24 * H);
    const rows = season ? state.season : state.recent.concat(state.nearRows);
    const dirs = new Map();                     // wind direction at a station and time: title line and arrows
    for (const [sid, pts] of Object.entries(POW.series(rows, "wind_from_direction", from))) {
      for (const p of pts) if (p.y !== null) dirs.set(`${sid}|${p.x}`, p.y);
    }
    const binH = season ? 24 : PRECIP_BIN_H[state.days] || 1;
    for (const def of CHARTS) {
      const series = POW.series(rows, def.variable, from, { transform: def.transform });
      const shown = state.stations.filter((s) => series[s.id] && series[s.id].some((p) => p.y !== null));
      const wrap = $(def.id).parentElement, note = $(def.id + "-none"), head = $(def.id + "-head");
      if (state.charts[def.id]) { state.charts[def.id].destroy(); delete state.charts[def.id]; }
      head.textContent = head.dataset.title;
      head.classList.remove("reading");
      const foot = $(def.id + "-foot");
      head.hidden = wrap.hidden = !shown.length;
      const hand = handProbes(def, from, now);
      if (foot) foot.hidden = !shown.length || (def.probes && !hand.length) || (def.direction && season);
      if (note) note.hidden = !!shown.length;
      if (!shown.length) continue;
      if (def.bars) renderPrecipTotal(shown, series, from);
      const datasets = shown.map((s) => ({ label: s.label, short: s.short, station: s.id,
        data: def.bars ? POW.precipBins(series[s.id], binH) : series[s.id],
        borderColor: s.color, backgroundColor: s.color, hidden: state.hidden.has(s.id),
        ...(def.bars ? { type: "bar", barPercentage: 0.85, categoryPercentage: 1, borderWidth: 0 } : {}) }));
      const chart = state.charts[def.id] = new Chart($(def.id), { type: "line", data: { datasets },
        options: chartOptions(def, from, now, days, !state.hidden.has(STATION) && POW.shallowBand(series[STATION]), season),
        plugins: [dayRow, crosshair, freezing, shallow, probes, arrows] });
      chart.$dirs = dirs;
      chart.$binH = def.bars ? binH : 0;
      // one station's value in the title line: colour key, short name, value (and wind direction)
      chart.$readout = (ds, p, text) => {
        if (text === undefined) {
          const fmt = ds.station === STATION && def.ownFmt ? def.ownFmt : def.fmt;
          text = fmt(p.y, p);
          if (def.direction) { const d = dirs.get(`${ds.station}|${p.x}`); if (d !== undefined) text += " " + POW.compass(d); }
        }
        const key = el("span", { class: "key line" }); key.style.background = ds.borderColor;
        return el("span", { class: "item", title: ds.label }, key, el("span", { class: "name", text: ds.short }), " ", text);
      };
      fitHead(def, chart);
    }
  }

  // under the precipitation chart: each shown station's total for the range
  function renderPrecipTotal(shown, series, from) {
    const parts = shown.filter((s) => !state.hidden.has(s.id)).map((s) => {
      const t = POW.precipTotal(series[s.id], from);
      if (!t) return null;
      return `${s.short} ${t.mm.toFixed(1)} mm` + (t.missing ? ` (${t.missing} h without a reading)` : "");
    }).filter(Boolean);
    const range = state.days === "season" ? "this season" : state.days === 1 ? "in the last 24 hours" : `in the last ${state.days} days`;
    $("chart-precip-total").textContent = parts.length ? `Total ${range}: ${parts.join(", ")}.` : "";
  }

  function renderTable(now) {
    const body = $("table-24h");
    body.replaceChildren();
    const rows = POW.readings(state.recent, state.site, now - TABLE_HOURS * H, now);
    if (!rows.length) {
      body.append(el("tr", {}, el("td", { colspan: "4", class: "muted", text: "No readings in the last 24 hours." })));
      return;
    }
    const val = (v, f) => (v === undefined ? "–" : f(v));
    for (const r of rows) {
      body.append(el("tr", {},
        el("td", { class: "nowrap", text: POW.fmtDateTime(r.ms) }),
        el("td", { class: "num", text: val(r.snow_depth, POW.depthText) }),
        el("td", { class: "num", text: val(r.air_temperature, POW.fmtTemp) }),
        el("td", { class: "num", text: val(r.relative_humidity, (v) => `${Math.round(v)}%`) })));
    }
  }

  // -- webcams: newest image, and a slider back through the last few days --
  function renderWebcams() {
    const box = $("webcam-body");
    const idx = state.webcams;
    $("webcams").hidden = false;
    if (!idx || !idx.enabled) {
      box.replaceChildren(el("p", { class: "muted", text: "Webcam images are not available here yet." }));
      return;
    }
    box.replaceChildren();
    state.camLive = [];
    for (const cam of idx.cameras) box.append(camera(cam, idx.keep_hours));
    box.append(el("p", { class: "small muted", text: idx.credit }));
  }

  function camera(cam, keepHours) {
    // the frames of the time lapse, then the newest image from Shames itself
    const frames = cam.frames.map((f) => ({ src: "webcams/" + f.file, ms: POW.ms(f.time_utc) }))
      .concat([{ src: POW.freshUrl(cam.live_url, Date.now()), ms: null }]);
    const img = el("img", { class: "cam", alt: `${cam.label} webcam`, loading: "lazy", src: frames[frames.length - 1].src });
    const cap = el("figcaption", {});
    const slider = el("input", { type: "range", min: "0", max: String(frames.length - 1),
                                 value: String(frames.length - 1), "aria-label": `${cam.label}: go back in time` });
    const play = el("button", { type: "button", text: "▶ Last " + Math.round(keepHours / 24) + " days" });
    // one image back or forward
    const prev = el("button", { type: "button", class: "step", text: "‹", "aria-label": `${cam.label}: earlier image` });
    const next = el("button", { type: "button", class: "step", text: "›", "aria-label": `${cam.label}: later image` });
    let i = frames.length - 1, timer = null;
    const show = () => {
      img.src = frames[i].src;
      cap.textContent = frames[i].ms === null ? `${cam.label}: newest image (its time is printed on it)`
        : `${cam.label}: ${POW.fmtDateTime(frames[i].ms)} BC · ${i + 1} of ${frames.length - 1}`;
      slider.value = String(i);
      prev.disabled = i === 0;
      next.disabled = i === frames.length - 1;
    };
    const stop = () => { clearInterval(timer); timer = null; play.textContent = "▶ Last " + Math.round(keepHours / 24) + " days"; };
    slider.addEventListener("input", () => { if (timer) stop(); i = Number(slider.value); show(); });
    for (const [b, d] of [[prev, -1], [next, 1]]) {
      b.addEventListener("click", () => { if (timer) stop(); i = Math.min(frames.length - 1, Math.max(0, i + d)); show(); });
    }
    play.addEventListener("click", () => {
      if (timer) { stop(); return; }
      frames.forEach((f) => { const p = new Image(); p.src = f.src; });     // preload
      i = 0; show();
      play.textContent = "❚❚ Pause";
      timer = setInterval(() => { if (++i >= frames.length) { i = frames.length - 1; show(); stop(); } else show(); }, 400);
    });
    show();
    // on refresh: a fresh newest image, swapped in only if it is the one showing
    state.camLive.push((nowMs) => {
      const live = frames[frames.length - 1], src = POW.freshUrl(cam.live_url, nowMs);
      if (live.src === src) return;
      live.src = src;
      if (i === frames.length - 1) img.src = src;
    });
    const controls = frames.length > 1 ? el("div", { class: "controls" }, play, slider, el("span", { class: "steps" }, prev, next))
      : el("p", { class: "small muted", text: "No time lapse yet: no daylight images in the last few days." });
    const note = POW.camNote(cam.latest_utc, Date.now());
    return el("div", { class: "camera" }, el("h3", { text: cam.label }),
      note ? el("p", { class: "small muted cam-note", text: note }) : null, el("figure", {}, img, cap), controls);
  }

  // -- Station health charts: battery and clock over HEALTH_DAYS, from
  //    health.csv (fetched when the section opens, once per data refresh) --
  async function healthCharts(now) {
    if (state.healthMs !== state.fetchedMs) {
      state.health = POW.parseCSV(await getText("v1/health.csv"));
      state.healthMs = state.fetchedMs;
    }
    const from = now - HEALTH_DAYS * 24 * H;
    const muted = css("--text-muted"), grid = css("--grid"), axisLine = css("--axis");
    const color = css("--series-1"), sdColor = css("--series-2"), warn = css("--warning");
    const options = (y, axis) => ({
      animation: false, parsing: false, normalized: true, maintainAspectRatio: false, events: [],
      scales: {
        x: { type: "linear", min: from, max: now,
             afterBuildTicks: (ax) => { ax.ticks = POW.ticks(from, now, 24).map((value) => ({ value })); },
             ticks: { color: muted, maxRotation: 0, autoSkip: false,
                      callback(v, i, ticks) {
                        if (!labelled(this.chart, i, ticks.length)) return "";
                        const b = POW.bc(v);
                        return `${b.day} ${b.mon}`;
                      } },
             grid: { color: (ctx) => (ctx.tick && labelled(ctx.chart, ctx.index, ctx.chart.scales.x.ticks.length) ? grid : "transparent") },
             border: { color: axisLine } },
        y: { ticks: { color: muted, callback: axis, maxTicksLimit: 5 }, grid: { color: grid }, border: { display: false }, ...y },
      },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      elements: { point: { radius: 0 }, line: { borderWidth: 2, tension: 0 } },
      spanGaps: false,
    });
    const draw = (id, datasets, opts) => {
      if (state.charts[id]) { state.charts[id].destroy(); delete state.charts[id]; }
      const has = datasets.some((d) => !d.reference && d.data.some((p) => p.y !== null));
      $(id).parentElement.hidden = !has;
      $(id + "-none").hidden = has;
      if (has) state.charts[id] = new Chart($(id), { type: "line", data: { datasets }, options: opts });
    };

    // battery: the band of each message's level, the SD card's exact voltage, the alarm level
    const band = POW.batteryBand(state.health, from);
    const sd = (POW.series(state.recent, "battery_voltage", from)[STATION] || []);
    const fill = color + "66";                  // the band, see-through
    draw("chart-battery", [
      { data: band.low, stepped: "after", borderWidth: 0, borderColor: fill, backgroundColor: fill },
      { data: band.high, stepped: "after", borderWidth: 0, borderColor: fill, backgroundColor: fill, fill: "-1" },
      { data: sd, borderColor: sdColor, borderWidth: 1.5 },
      { reference: true, data: [{ x: from, y: BATTERY_ALARM_V }, { x: now, y: BATTERY_ALARM_V }],
        borderColor: warn, borderWidth: 1.5, borderDash: [5, 4] },
    ], options({ suggestedMin: 3.3, suggestedMax: 4.0 }, (v) => `${v.toFixed(1)}`));

    // clock: one dot per message
    const clock = POW.series(state.health, "clock_offset", from)[STATION] || [];
    draw("chart-clock", [
      { data: clock.filter((p) => p.y !== null), showLine: false, pointRadius: 2, borderColor: color, backgroundColor: color },
      { reference: true, data: [{ x: from, y: 0 }, { x: now, y: 0 }], borderColor: axisLine, borderWidth: 1 },
    ], options({ suggestedMin: -10, suggestedMax: 10, ticks: { color: muted, maxTicksLimit: 5, stepSize: 5,
                                                                callback: (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}` } }));
  }

  // ---- "More" sections, filled when opened ----------------------------------
  const sections = {
    details(now) {
      const body = $("table-details");
      body.replaceChildren();
      for (const r of POW.readings(state.recent, state.site, now - TABLE_HOURS * H, now)) {
        const val = (v, f) => (v === undefined ? "–" : f(v));
        body.append(el("tr", {},
          el("td", { class: "nowrap", text: POW.fmtDateTime(r.ms) }),
          el("td", { class: "num", text: val(r.snow_depth, (v) => `${v} cm`) }),
          el("td", { class: "num", text: val(r.air_temperature, POW.fmtTemp) }),
          el("td", { class: "num", text: val(r.relative_humidity, (v) => `${v}%`) })));
        // labels on their own line, only when there is more to say than "Provisional"
        const extra = r.rows.map(POW.labelText).filter((t) => t !== "Provisional");
        if (extra.length) {
          body.append(el("tr", { class: "label-row" }, el("td", { colspan: "4", class: "small muted",
            text: [...new Set(extra)].join("; ") })));
        }
      }
      const sd = $("sd-values");
      sd.replaceChildren();
      const names = { air_pressure: "Air pressure", battery_voltage: "Battery", enclosure_temperature: "Inside the logger box" };
      const siteName = Object.fromEntries((state.sites.sites || []).map((s) => [s.id, s.name]));
      for (const [k, name] of Object.entries(names)) {
        const v = state.latest.values[k];
        if (!v) continue;
        sd.append(el("li", { text: `${name}: ${v.value} ${v.unit === "degC" ? "°C" : v.unit} — ` +
          `${POW.fmtDay(POW.ms(v.time_utc))} (${POW.ageText(POW.ageHours(v.time_utc, now))}), ${siteName[v.site_id] || v.site_id}` }));
      }
    },

    health(now) {
      const st = state.status.stations[STATION];
      const dl = $("health-list");
      dl.replaceChildren();
      const add = (k, v) => dl.append(el("dt", { text: k }), el("dd", {}, v));
      add("Last message from the station", st.last_message_utc ?
        `${POW.fmtDateTime(POW.ms(st.last_message_utc))} (${POW.ageText(POW.ageHours(st.last_message_utc, now))})` : "none");
      add("Files built", `${POW.fmtDateTime(POW.ms(state.status.built_utc))} (${POW.ageText(POW.ageHours(state.status.built_utc, now))})`);
      add("Battery (by radio)", POW.batteryText(st));
      add("Station clock", st.clock_offset_min === null ? "unknown" : `${st.clock_offset_min >= 0 ? "+" : ""}${st.clock_offset_min} min off`);
      const sd = (state.status.info.sd_downloads || []).slice(-1)[0];
      add("Last SD card download", sd ? sd.download : "none");
      const alarms = state.status.alarms || [];
      add("Alarms", alarms.length ? el("ul", {}, ...alarms.map((a) => el("li", { text: a.message }))) : "none");
      dl.append(el("dt", { text: "" }), el("dd", {}, link(`${REPO}/issues`, "Open alarm Issues on GitHub")));
      return healthCharts(now);
    },
  };

  function runSection(name) {
    const box = document.querySelector(`details[data-section="${name}"] .section-body`);
    const old = box && box.querySelector(".section-error");
    if (old) old.remove();
    Promise.resolve().then(() => sections[name](Date.now())).catch(() => {
      if (box) box.prepend(el("p", { class: "muted section-error", text: "Could not load this section." }));
    });
  }

  // ---- main ------------------------------------------------------------------
  function renderAll() {
    const now = Date.now();
    state.stations = stationList();
    renderBanner(now);
    renderTabs();
    renderTiles(now);
    renderUpdated(now);
    renderPicker();
    renderCharts(now);
    renderTable(now);
    renderCredits();
    for (const d of document.querySelectorAll("details[data-section]")) if (d.open) runSection(d.dataset.section);
  }

  function renderCredits() {
    // one line per owner's terms (the licence text carries the owner's credit)
    const ul = $("nearby-credit");
    const groups = new Map();
    for (const s of state.stations.filter((x) => x.id !== STATION)) {
      const k = s.licence || s.operator || "";
      groups.set(k, (groups.get(k) || []).concat(s.label));
    }
    ul.replaceChildren(...[...groups].map(([terms, labels]) => el("li", { text: `${labels.join(", ")}: ${terms}` })));
    ul.hidden = !ul.children.length;
  }

  async function load() {
    const opt = (p) => p.catch(() => null);           // optional files: the page works without them
    const [latest, status, sites, recent, near, nearRows, webcams, probeList] = await Promise.all([
      getJSON("v1/latest.json"), getJSON("v1/status.json"), getJSON("v1/sites.json"), getText("v1/recent.csv"),
      opt(getJSON("v1/nearby_latest.json")), opt(getText("v1/nearby_recent.csv")), opt(getJSON("webcams/index.json")),
      opt(getJSON("v1/probes.json"))]);
    const firstLoad = !state.status;
    Object.assign(state, { latest, status, sites, recent: POW.parseCSV(recent), site: POW.currentSite(sites),
                           near: near || { stations: {} }, nearRows: nearRows ? POW.parseCSV(nearRows) : [],
                           probes: probeList });
    state.fetchedMs = Date.now();
    if (firstLoad || JSON.stringify(webcams) !== JSON.stringify(state.webcams)) {
      state.webcams = webcams;
      renderWebcams();
    } else {
      for (const f of state.camLive) f(state.fetchedMs);
    }
  }

  // -- "Next message about 09:29–09:49 · ↻ Refresh" in the snow depth box
  //    (no time once the message is overdue: the warning line says so; nor on
  //    the Bottom tab, whose station does not report by satellite message) --
  function renderUpdated(now) {
    if (state.fetchedMs === null || state.readingMs === undefined) return;
    $("updated").hidden = false;
    const st = state.status.stations[STATION];
    const next = POW.nextMessage(st.last_message_utc, st.clock_offset_min, now);
    $("next").textContent = next === null || state.tab === "bottom" ? "" : POW.nextText(next, now) + " ·";
  }

  function start() {
    for (const e of document.querySelectorAll(".bc-label")) e.textContent = BC_LABEL;
    state.hidden = new Set(store.get("powometer.hidden") || []);
    const days = store.get("powometer.days");
    if (CHART_DAYS.includes(days)) state.days = days;
    for (const b of document.querySelectorAll("#range button")) {
      b.addEventListener("click", () => {
        state.days = rangeOf(b);
        store.set("powometer.days", state.days);
        renderRange();
        if (state.status) renderCharts(Date.now());
      });
    }
    renderRange();
    for (const def of CHARTS) { const head = $(def.id + "-head"); head.dataset.title = head.textContent; }
    listenCharts();
    for (const d of document.querySelectorAll("details[data-section]")) {
      d.addEventListener("toggle", () => { if (d.open && state.status) runSection(d.dataset.section); });
    }
    // a link like .../#health opens that section
    const openHash = () => {
      const t = document.getElementById(location.hash.slice(1));
      if (t && t.tagName === "DETAILS") t.open = true;
      if (t) t.scrollIntoView();
    };
    window.addEventListener("hashchange", openHash);
    const tabs = [...document.querySelectorAll("#now-tabs button")];
    for (const t of tabs) {
      t.addEventListener("click", () => showTab(t.dataset.tab));
      t.addEventListener("keydown", (e) => {               // two tabs: either arrow goes to the other
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const other = tabs.find((x) => x !== t);
        showTab(other.dataset.tab);
        other.focus();
      });
    }
    const button = $("refresh");
    let busy = null;                       // the refresh under way, so taps don't pile up
    const refresh = () => busy || (busy = (async () => {
      button.disabled = true;
      button.textContent = "Updating…";
      try {
        await load();
        renderAll();
      } catch (e) {
        const b = $("banner");
        b.hidden = false;
        b.className = "banner stale";
        b.textContent = "Could not load the data. Check your connection; the values shown (if any) may be old.";
      } finally {
        button.disabled = false;
        button.textContent = "↻ Refresh";
        renderUpdated(Date.now());
        busy = null;
      }
    })());
    const tick = () => { if (state.status) { const n = Date.now(); renderBanner(n); renderTiles(n); renderUpdated(n); } };
    // A phone app from the home screen has no reload button, and the phone
    // pauses it in the background: refresh when it is back on screen.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      if (state.fetchedMs === null || Date.now() - state.fetchedMs > REOPEN_MIN * 60e3) refresh(); else tick();
    };
    button.addEventListener("click", refresh);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", (e) => { if (e.persisted) back(); });
    refresh().then(openHash);
    setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MIN * 60e3);
    setInterval(tick, 60e3);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (state.status) renderAll(); });
  }
  start();
})();
