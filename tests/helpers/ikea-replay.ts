import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mergedFixture, setStock } from './fixtures';

/**
 * A local HTTP server that speaks the same protocol as api.commerce.ikea.com,
 * serving recorded real catalog responses and synthetic shared lists. The app
 * talks to it through its normal HTTP client, so the full network code path is
 * exercised; only the remote host differs.
 */
export class IkeaReplay {
  readonly lists = new Map<string, { itemNo: string; itemQty: string }[]>();
  readonly stockOverrides = new Map<string, number>();
  failMode: null | { status: number; times: number } = null;
  requests: string[] = [];
  private server: Server | null = null;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.requests.push(`${req.method} ${req.url}`);
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (this.failMode && this.failMode.times > 0) {
          this.failMode.times -= 1;
          return send(this.failMode.status, { status: this.failMode.status, error: { type: 'unknown', message: 'Service Unavailable' } });
        }
        const url = req.url ?? '';
        if (req.method === 'POST' && url === '/il/he/favourites/api/purchase-code/get') {
          const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { inStorePurchaseCode?: string };
          const list = this.lists.get(body.inStorePurchaseCode ?? '');
          // Mirrors the real API: HTTP 400 with status 404 in the body.
          if (!list) return send(400, { status: 404, error: { type: 'unknown', message: 'Not Found' } });
          return send(200, { results: list });
        }
        const m = /^\/il\/he\/favourites\/api\/item-meta-data\/stores\/(\d+)\/items\/([^/]+)\/$/.exec(url);
        if (req.method === 'GET' && m) {
          const [, storeId, items] = m as unknown as [string, string, string];
          const numbers = items.split(',');
          if (numbers.some((n) => !/^[0-9]{8,15}$/.test(n))) {
            return send(400, { status: 400, error: { type: 'unknown', message: 'itemNos[0] value does not match regex pattern' } });
          }
          const data = mergedFixture(storeId, numbers, (d) => {
            for (const [itemNo, qty] of this.stockOverrides) setStock(d, storeId, itemNo, qty);
          });
          return send(200, { productListData: data });
        }
        send(404, { status: 404, error: { type: 'unknown', message: 'Not Found' } });
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  reset() {
    this.lists.clear();
    this.stockOverrides.clear();
    this.failMode = null;
    this.requests = [];
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }
}
