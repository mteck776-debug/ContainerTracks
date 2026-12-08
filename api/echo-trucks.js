/*
 * ECHO (Cleanaway municipal portal) - truck tracking API
 * Base: https://muni.cleanaway.com.au/web
 * Auth: your signed-in ECHO browser session (cookie). Run this on a
 *       muni.cleanaway.com.au page (DevTools console, a userscript, or a
 *       bookmarklet) so requests carry your session automatically.
 *
 * Endpoints (all GET, JSON):
 *
 *  1. Live positions of every truck on a contract
 *     /map/resources?layerType=resources&contractId=105&fixedLayer=true
 *     -> { resources: [ { id, name, type, position:{lat,lon}, positionDate,
 *          positionDescription (street, sometimes blank), heading (deg),
 *          speed (km/h), roundTotalTasks, roundCompletedTasks, ... } ] }
 *     contractId 105 = Cairns.
 *
 *  2. GPS trail (breadcrumbs + truck events) for one truck
 *     /map/resources/{id}/history?fromDate=YYYY-MM-DDTHH:mm:ss
 *                                &toDate=YYYY-MM-DDTHH:mm:ss&positionQuality=30
 *     -> [ { position:{lat,lon}, positionDate, speed, heading ("N","SW"...),
 *          event ("ECHOKit", "Tailgate State", "RHDrive State"...),
 *          roundInstance ("Refuse 04 : Tue"), roundInstanceId, deviceId } ]
 *
 *  3. Rounds the truck is on, with the round area polygon
 *     /map/resources/{id}/rounds?fromDate=...&toDate=...
 *     -> [ { id, round, role, shift, startDate, endDate, polygon:[{latitude,longitude}] } ]
 *
 *  4. Truck details
 *     /map/resources/{id}/details
 *     -> { resourceId, name, type, contract, startDate, endDate, extendedData }
 *
 *  5. Today's rounds
 *     /map/round-instances/basic-data?layerType=resources&contractId=105
 *         &fromDate=...&toDate=...&fixedLayer=true
 *     -> [ { roundInstanceId, roundGroup ("Recycling 103"), round ("Tue WK 2"),
 *          service, shift, startDate2, resourcesUrl, ... } ]
 *
 *  6. Who and what is on a round (the "Resources" tab: driver + truck)
 *     /map/round-instances/{roundInstanceId}/resources?scheduledDate=YYYY-MM-DD
 *     -> [ { id, resource ("Wontae Chung" / "SL01867"), resourceType
 *          ("Driver" / "Sidelift"...), resourceState, clientReference,
 *          start, end, actualStart, actualEnd, isDefault } ]
 *     Drivers are matched to the truck(s) on the same round.
 *
 * ECHO seems to allow one session per account: signing in elsewhere
 * signs this one out (calls then return 401 "Unauthorized").
 * Times are local Brisbane time, no timezone suffix.
 * Read-only. Keep polling gentle (e.g. once every 30-60 s).
 */

const ECHO = (() => {
  const BASE = 'https://muni.cleanaway.com.au/web';
  const CAIRNS = 105;

  const pad = n => String(n).padStart(2, '0');
  const fmt = d =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const ymd = d => fmt(d).slice(0, 10);
  const NON_VEHICLE = /driver|loader|offsider|crew|operator/i;

  async function get(path, params = {}) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch(`${BASE}${path}${qs ? '?' + qs : ''}`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.redirected) throw new Error('ECHO: not signed in (or signed out by another login)');
    if (!res.ok) throw new Error(`ECHO ${res.status} on ${path}`);
    return res.json();
  }

  /** Today's rounds (or another day's). */
  function roundsForDay(day = new Date(), contractId = CAIRNS) {
    const from = startOfDay(day);
    const to = new Date(from.getTime() + (24 * 60 - 1) * 60000);
    return get('/map/round-instances/basic-data', {
      layerType: 'resources', contractId, fromDate: fmt(from), toDate: fmt(to), fixedLayer: true,
    });
  }

  /** Driver + truck list for one round. */
  function roundResources(roundInstanceId, day = new Date()) {
    return get(`/map/round-instances/${roundInstanceId}/resources`, { scheduledDate: ymd(day) });
  }

  /**
   * Map of truck id -> { truck, drivers: [...], rounds: [...] } for the day.
   * One request per round (~40 for Cairns), so it is cached for 15 minutes.
   */
  let assignCache = { key: null, at: 0, map: null };
  async function assignments(day = new Date(), contractId = CAIRNS, maxAgeMin = 15) {
    const key = `${contractId}:${ymd(day)}`;
    if (assignCache.key === key && Date.now() - assignCache.at < maxAgeMin * 60000) return assignCache.map;
    const rounds = await roundsForDay(day, contractId);
    const map = {};
    for (const r of rounds) {                       // sequential = light on the server
      let res;
      try { res = await roundResources(r.roundInstanceId, day); } catch (e) { console.warn(e); continue; }
      const drivers = res.filter(x => /driver/i.test(x.resourceType)).map(x => x.resource);
      const vehicles = res.filter(x => !NON_VEHICLE.test(x.resourceType));
      const roundName = `${r.roundGroup} ${r.round}`.trim();
      for (const v of vehicles) {
        const a = (map[v.id] = map[v.id] || { truck: v.resource, drivers: [], rounds: [] });
        for (const d of drivers) if (!a.drivers.includes(d)) a.drivers.push(d);
        if (!a.rounds.includes(roundName)) a.rounds.push(roundName);
      }
    }
    assignCache = { key, at: Date.now(), map };
    return map;
  }

  /** Every truck's latest position, plus today's assigned driver(s) and round(s). */
  async function trucks(contractId = CAIRNS, { withDrivers = true } = {}) {
    const j = await get('/map/resources', { layerType: 'resources', contractId, fixedLayer: true });
    const assign = withDrivers ? await assignments(new Date(), contractId) : {};
    return j.resources.map(r => ({
      driver: (assign[r.id]?.drivers || []).join(', ') || null,
      round: (assign[r.id]?.rounds || []).join(', ') || null,
      id: r.id,
      name: r.name,
      type: r.type,
      lat: r.position.lat,
      lon: r.position.lon,
      speedKmh: Math.round(r.speed * 10) / 10,
      heading: r.heading,
      street: r.positionDescription || '',
      lastSeen: r.positionDate,
      minutesAgo: Math.round((Date.now() - new Date(r.positionDate)) / 60000),
    }));
  }

  /** One truck by fleet name, e.g. 'SL01858'. */
  async function truck(name, contractId = CAIRNS) {
    return (await trucks(contractId)).find(t => t.name.toUpperCase() === name.toUpperCase()) || null;
  }

  /** GPS trail for a truck id (defaults to today so far). */
  function trail(id, from = startOfDay(), to = new Date(), positionQuality = 30) {
    return get(`/map/resources/${id}/history`, { fromDate: fmt(from), toDate: fmt(to), positionQuality });
  }

  /** Rounds (with polygons) for a truck id. */
  function rounds(id, from = startOfDay(), to = new Date()) {
    return get(`/map/resources/${id}/rounds`, { fromDate: fmt(from), toDate: fmt(to) });
  }

  /** Static details for a truck id. */
  function details(id) {
    return get(`/map/resources/${id}/details`);
  }

  /** Call onUpdate(trucks) every `seconds`. Returns a stop() function. */
  function watch(onUpdate, seconds = 60, contractId = CAIRNS) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try { onUpdate(await trucks(contractId)); } catch (e) { console.error(e); }
      if (!stopped) setTimeout(tick, seconds * 1000);
    };
    tick();
    return () => { stopped = true; };
  }

  return { trucks, truck, trail, rounds, details, watch, assignments, roundsForDay, roundResources, fmt };
})();

/* Examples (paste into the console on a muni.cleanaway.com.au tab):
 *   console.table(await ECHO.trucks());       // includes driver + round
 *   await ECHO.truck('SL01858');
 *   await ECHO.assignments();                  // truck id -> drivers/rounds today
 *   const t = await ECHO.trail(1636);          // today's breadcrumbs
 *   const stop = ECHO.watch(list => console.table(list), 60);
 */
if (typeof module !== 'undefined') module.exports = ECHO;
