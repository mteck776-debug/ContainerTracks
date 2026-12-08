/*
 * COEX (Allotrac) - truck tracking API
 * Base: https://coex.allotrac.com.au/index.php?module=tracker&controller=ajax&tmpl=ajax&task=...
 * Auth: your signed-in COEX browser session (cookie). Run this on a
 *       coex.allotrac.com.au page (DevTools console, userscript, bookmarklet).
 *
 * Endpoints (all GET; responses are JSON even though labelled text/html):
 *
 *  1. loadTrucksLocation  - latest position of every truck (the main one)
 *     &tracker_historydate=DD-MM-YYYY&tracker_historydate2=DD-MM-YYYY
 *     &tracker_historytime=00:00&tracker_historytime2=23:59
 *     -> [ { TruckID, LicencePlate, identifier (fleet no./name),
 *          history_gps "lat,lon", Speed, Heading, lastrecorded (Brisbane time),
 *          status (job status id), lastJob, driver_id, FirstNames, LastName,
 *          FleetName, ... } ]
 *     Note: the raw response also includes the driver's phone push token
 *     (gcm_token) and device id. This client drops them.
 *
 *  2. loadTruckOnlineStatus&truckIDs=132,135,...
 *     -> [ { truck_id, driver_id, login_time, logout_time (null = still logged on) } ]
 *
 *  3. loadTruckCurrentJob&tracker_historydate=DD-MM-YYYY&truck_id=132   (today only)
 *     -> { idJobCustomer, status_id, status (HTML link), origin, destination
 *          (HTML, <br/> separated), jobReference, items }
 *
 *  4. loadTruckPathHistory2&truck_id=132 + the same 4 date/time params as #1
 *     -> GeoJSON FeatureCollection of points:
 *        { geometry.coordinates:[lon,lat], properties:{ time, speed, heading } }
 *
 *  5. loadTrucks - the truck list as an HTML table (fleet, class, ids).
 *
 * Speed units aren't labelled by the site; treat as unconfirmed.
 * Read-only. Keep polling gentle (once every 30-60 s).
 */

const COEX = (() => {
  const BASE = 'https://coex.allotrac.com.au/index.php?module=tracker&controller=ajax&tmpl=ajax&task=';
  const pad = n => String(n).padStart(2, '0');
  const ddmmyyyy = d => `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
  const hhmm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const stripHtml = s => (s || '').replace(/<br\s*\/?\s*>/gi, ', ').replace(/<[^>]+>/g, '').trim();

  function range(from, to) {
    const now = new Date();
    from = from || new Date(now.getFullYear(), now.getMonth(), now.getDate());
    to = to || new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59);
    return {
      tracker_historydate: ddmmyyyy(from), tracker_historydate2: ddmmyyyy(to),
      tracker_historytime: hhmm(from), tracker_historytime2: hhmm(to),
    };
  }

  async function get(task, params = {}) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch(BASE + task + (qs ? '&' + qs : ''), {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`COEX ${res.status} on ${task}`);
    try { return JSON.parse(text); }
    catch { throw new Error('COEX: not JSON - probably signed out'); }
  }

  /** Every truck's latest position, with driver and online status. */
  async function trucks() {
    const raw = await get('loadTrucksLocation', range());
    const ids = raw.map(t => t.TruckID).join(',');
    const online = ids ? await get('loadTruckOnlineStatus', { truckIDs: ids }) : [];
    const on = Object.fromEntries(online.map(o => [o.truck_id, o]));
    return raw.map(t => {
      const [lat, lon] = (t.history_gps || ',').split(',').map(Number);
      const o = on[t.TruckID];
      return {
        id: Number(t.TruckID),
        rego: t.LicencePlate,
        name: t.identifier,
        lat, lon,
        speed: Number(t.Speed),
        heading: Number(t.Heading),
        lastSeen: t.lastrecorded,
        minutesAgo: Math.round((Date.now() - new Date(t.lastrecorded.replace(' ', 'T'))) / 60000),
        driver: [t.FirstNames, t.LastName].filter(Boolean).join(' ') || null,
        loggedOn: !!(o && !o.logout_time),
        jobStatusId: t.status,
        lastJob: t.lastJob,
        fleet: t.FleetName,
      };
    });
  }

  /** One truck by rego or fleet name, e.g. '915WPG' or 'M9006'. */
  async function truck(q) {
    q = q.toUpperCase();
    return (await trucks()).find(t => t.rego.toUpperCase() === q || (t.name || '').toUpperCase().includes(q)) || null;
  }

  /** The job a truck is on right now (today only). */
  async function currentJob(truckId) {
    const j = await get('loadTruckCurrentJob', { tracker_historydate: ddmmyyyy(new Date()), truck_id: truckId });
    if (!j || !j.idJobCustomer) return null;
    return {
      jobId: j.idJobCustomer, status: stripHtml(j.status), statusId: j.status_id,
      from: stripHtml(j.origin), to: stripHtml(j.destination),
      reference: j.jobReference, items: j.items,
    };
  }

  /** GPS breadcrumbs for a truck (defaults to today). */
  async function path(truckId, from, to) {
    const g = await get('loadTruckPathHistory2', { ...range(from, to), truck_id: truckId });
    return g.features.map(f => ({
      lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
      time: f.properties.time, speed: Number(f.properties.speed), heading: Number(f.properties.heading),
    }));
  }

  /** Call onUpdate(trucks) every `seconds`. Returns stop(). */
  function watch(onUpdate, seconds = 60) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try { onUpdate(await trucks()); } catch (e) { console.error(e); }
      if (!stopped) setTimeout(tick, seconds * 1000);
    };
    tick();
    return () => { stopped = true; };
  }

  return { trucks, truck, currentJob, path, watch };
})();

/* Examples (console on a coex.allotrac.com.au tab):
 *   console.table(await COEX.trucks());
 *   await COEX.currentJob(132);
 *   const p = await COEX.path(132);              // today's breadcrumbs
 *   const stop = COEX.watch(l => console.table(l), 60);
 */
if (typeof module !== 'undefined') module.exports = COEX;
