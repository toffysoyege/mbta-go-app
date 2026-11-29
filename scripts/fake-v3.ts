// A tiny fake MBTA V3 vehicle stream for local smoke runs of make vehicles:
//   npx tsx scripts/fake-v3.ts [port]
//   make vehicles VEHICLES_ARGS="--url http://127.0.0.1:3999 --seconds 35"
// It sends a reset with two vehicles, then one update every 5 s. Test data only.

import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 3999);
const vehicle = (id: string, route: string, lon: number, lat: number, at: Date) => ({
  type: 'vehicle',
  id,
  attributes: {
    latitude: lat,
    longitude: lon,
    bearing: 90,
    speed: null,
    current_status: 'IN_TRANSIT_TO',
    current_stop_sequence: 10,
    direction_id: 0,
    label: id,
    revenue: 'REVENUE',
    updated_at: at.toISOString(),
  },
  relationships: {
    route: { data: { type: 'route', id: route } },
    trip: { data: { type: 'trip', id: `fake-${id}` } },
    stop: { data: null },
  },
});

createServer((req, res) => {
  if (!req.url?.startsWith('/vehicles')) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('reset', [
    vehicle('fake-red', 'Red', -71.0624, 42.3564, new Date()),
    vehicle('fake-bus', '1', -71.0865, 42.3467, new Date()),
  ]);
  let lon = -71.0624;
  const t = setInterval(() => {
    lon -= 0.001;
    send('update', vehicle('fake-red', 'Red', lon, 42.3564, new Date()));
  }, 5000);
  req.on('close', () => clearInterval(t));
}).listen(port, '127.0.0.1', () => console.log(`fake V3 on http://127.0.0.1:${port}`));
