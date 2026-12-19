import type { Response } from 'express';
import { EventEmitter } from 'node:events';

// Namespace by license as well as job. Cross-product streams must never
// receive pipeline events even if their resource ids coincide.
const events = new EventEmitter();
export function pipelineEvents(licenseId: string, id: string) {
  const channel = licenseId + ':' + id;
  return {
    publish(data: object, terminal: boolean) {
      events.emit(channel, data, terminal);
    },
    subscribe(res: Response, initial: object, active: () => Promise<boolean>) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Accel-Buffering', 'no');
      res.write('data: ' + JSON.stringify(initial) + '\n\n');
      let queue = Promise.resolve();
      function send(data: object, terminal: boolean) {
        queue = queue.then(async () => {
          if (res.writableEnded || res.destroyed) return;
          if (!await active()) { res.end(); return; }
          res.write('data: ' + JSON.stringify(data) + '\n\n');
          if (terminal) res.end();
        }).catch(() => { res.end(); });
      }
      events.on(channel, send);
      res.once('close', () => events.off(channel, send));
    },
  };
}
