// A TCP pass-through that can be cut and restored, for `failure-drill --simulate`
// (PLAN 6.1). The app connects through it; `cut()` closes every connection and
// refuses new ones, which looks to the app like the service went away. It is a
// stand-in for `docker compose stop` when Compose cannot be used, not a
// replacement for the real drill.

import net from 'node:net';

export class TcpCut {
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  port = 0;

  constructor(
    private readonly target: { host: string; port: number },
    private readonly host = '127.0.0.1',
  ) {}

  /** Starts (or restarts, on the same port) passing connections through. */
  async open(): Promise<number> {
    const server = net.createServer((client) => {
      const upstream = net.connect(this.target.port, this.target.host);
      for (const s of [client, upstream]) {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
        s.on('error', () => {
          client.destroy();
          upstream.destroy();
        });
      }
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => resolve());
    });
    const addr = server.address();
    if (addr && typeof addr !== 'string') this.port = addr.port;
    this.server = server;
    return this.port;
  }

  /** Drops every open connection and refuses new ones until `open()`. */
  async cut(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
