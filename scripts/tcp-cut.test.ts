import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TcpCut } from './tcp-cut.js';

/** Sends one line and resolves with the echo, or rejects on a refused connection. */
function echoThrough(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    s.once('data', (d) => {
      resolve(String(d));
      s.destroy();
    });
    s.once('error', reject);
  });
}

describe('TcpCut', () => {
  let echo: net.Server;
  let echoPort = 0;

  beforeAll(async () => {
    echo = net.createServer((s) => s.pipe(s));
    await new Promise<void>((r) => echo.listen(0, '127.0.0.1', () => r()));
    echoPort = (echo.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((r) => echo.close(() => r()));
  });

  it('passes traffic, refuses it once cut, and passes it again on the same port', async () => {
    const cut = new TcpCut({ host: '127.0.0.1', port: echoPort });
    const port = await cut.open();
    expect(await echoThrough(port, 'one')).toBe('one');

    // A connection open at the moment of the cut is closed.
    const held = net.connect(port, '127.0.0.1');
    await new Promise((r) => held.once('connect', r));
    const closed = new Promise((r) => held.once('close', r));
    await cut.cut();
    await closed;
    await expect(echoThrough(port, 'two')).rejects.toThrow(/ECONNREFUSED/);

    expect(await cut.open()).toBe(port);
    expect(await echoThrough(port, 'three')).toBe('three');
    await cut.cut();
  });
});
