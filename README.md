# Jangkau

How far can you get from Dukuh Atas in 45 minutes without a car? Jangkau answers that for any point in Greater Jakarta, using the real timetables of KRL, MRT, LRT, the airport train and Transjakarta.

It also answers the more interesting question: what happens when something changes. Close a line, run it less often, or draw a new one, and the map shades the places that drop out of reach.

**[jangkau-indol.vercel.app](https://jangkau-indol.vercel.app)** (interface in Indonesian, no sign-up)

![Greater Jakarta with the KRL Cikarang line closed. Areas that can no longer be reached are hatched in red.](docs/jangkau.webp)

In the picture, the KRL Cikarang line is closed on a Monday morning. The area within 45 minutes of Dukuh Atas shrinks from 174 to 128 km², mostly around Jatinegara and Klender.

## The interesting parts

### Routing in the browser

A trip planner finds one route. This map needs the arrival time at all 8,011 stops, again for every point you drag the marker to. [`raptor.ts`](src/engine/raptor.ts) is an implementation of [RAPTOR](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/) with no routing library. It runs in a Web Worker, and the API runs the same file on the server.

One departure time would be misleading, because you might happen to walk onto the platform just as a train pulls in. Each answer is therefore the median of twelve departures spread over the hour, which means waiting time is counted. The twelve are searched from latest to earliest so each search can reuse what the previous one found.

### One bus line, eighteen variants

Transjakarta corridor 1 is not one route. The feed lists eighteen variants of it: full runs, short runs and detours, each with its own headway. My first version of "run this line every 5 minutes" applied the number to every variant, which quietly multiplied the number of buses.

Now a line's headway is measured on its busiest stretch across all variants, and changing it scales every variant by the same factor. A test checks that doubling the headway halves the number of trips.

### Changing trains is not free

A router that treats a station as a single point lets you step from the Bogor line to the Cikarang line at Manggarai in zero seconds. The KRL feed gives five minutes for that change, so those stations are split by platform group and joined with a walk of that length.

The opposite problem exists too. The feeds place LRT and KRL Manggarai 499 m apart, just over the walking limit between stops, and the router suggested a bus for one stop to get across. Platforms of the same station are now always connected.

### Editing together

A scenario is stored as a list of operations rather than a document. The server assigns the order while holding a lock on the scenario row. Each client shows its own change at once, then replays it on top of whatever others saved first. Every operation has its own id, so resending after a dropped connection is safe. See [`store.ts`](src/server/store.ts) and [`sync.ts`](src/client/sync.ts).

Edit links carry their key after the `#`, which browsers do not send when opening the page. The database only keeps a SHA-256 hash of it.

### Drawing the map

The travel times form a grid of 830 × 514 cells that is uploaded to WebGL as a texture. The shader works out the edge of the reachable area per pixel, so moving the time slider needs no new search. There are no map tiles. The shape of the city comes from the bus routes themselves.

## Speed

Median times on one Windows laptop, from `npm run ukur`:

| | |
| --- | ---: |
| Search from one point, one departure | 4.5 ms |
| Search from one point, twelve departures | 41 ms |
| Full map while dragging the marker (one departure) | 12 ms |
| Full map after letting go (twelve departures) | 164 ms |

A weekday has 68,179 trips. The network file is 822 kB compressed.

## Run it

You need Node.js 24 or newer.

```sh
npm install
npm run build
npm start        # http://localhost:4300
```

Scenarios are saved in an embedded PostgreSQL (PGlite) under `.data`. To use a PostgreSQL server instead, set `DATABASE_URL` and run `npm run migrasi` once.

`npm run jaringan` rebuilds the network file from the raw GTFS archives. CI does this on every push and fails if a single byte differs.

## Monitoring

The public site sends one trace per API request to [Telusur](https://telusur-ivory.vercel.app), where anyone can see it. A trace holds the method, route pattern, status code, duration and query names such as `SELECT operasi`. It never holds scenario ids, their contents or IP addresses. See [`telemetry.ts`](src/server/telemetry.ts).

Your own copy sends nothing. To trace it, set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and, if needed, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`.

## Tests

`npm test` covers, among other things:

- RAPTOR against a separately written brute-force search on 4,000 random networks
- three clients on an unreliable connection editing one scenario and ending up with the same result
- forty simultaneous saves receiving consecutive numbers (CI repeats the API tests on a real PostgreSQL server, since PGlite has a single connection)
- the Jakarta network itself, including transfer times, closed stations and a plausible ride from Bogor to Jakarta Kota

## What it does not know

- **Exact bus times.** Transjakarta publishes how often buses run, not when they reach each stop. Departures are derived from those intervals.
- **Traffic.** Everything follows the timetable. There are no live vehicle positions.
- **Barriers for pedestrians.** Walking distance is the straight line times 1.3, so rivers and toll roads are ignored, and near the coast a little sea is counted.
- **People.** The city-wide comparison measures area, not population.

## Data and licenses

Bus timetables: GTFS Static Transjakarta © 2026 PT Transportasi Jakarta, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), modified.

Rail timetables: [ModaHub by PetakPeta](https://github.com/ModaHub-PetakPeta/indonesia-train-gtfs) and © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). These are compiled by volunteers and are not official operator data.

[`data/SOURCES.md`](data/SOURCES.md) lists checksums and every change made to the data. This project is not affiliated with any of the operators.
