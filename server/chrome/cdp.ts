// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe (fd 3 = we write, fd 4 = we read, NUL-framed JSON).
// A pipe instead of a debugging port: no TCP socket any local program or web page could reach.
import { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';

export interface CdpEvent {
  method: string;
  params: Record<string, any>;
  sessionId?: string;
}

/** Splits a NUL-framed stream into messages; keeps a partial tail for the next chunk. */
export function frames(buffer: string, chunk: string): { messages: string[]; rest: string } {
  const parts = (buffer + chunk).split('\0');
  return { messages: parts.slice(0, -1).filter(Boolean), rest: parts[parts.length - 1] };
}

export class Cdp extends EventEmitter {
  private id = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private rest = '';
  private out: Writable;

  constructor(out: Writable, input: Readable) {
    super();
    this.out = out;
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      const f = frames(this.rest, chunk);
      this.rest = f.rest;
      for (const m of f.messages) this.dispatch(m);
    });
    input.on('close', () => this.close(new Error('chrome closed')));
    // Chrome dying breaks the pipes (EPIPE); an unhandled 'error' would kill the whole server.
    input.on('error', (e) => this.close(e));
    out.on('error', (e) => this.close(e));
  }

  private dispatch(text: string) {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(msg.error.message));
      else p?.resolve(msg.result ?? {});
    } else if (msg.method) this.emit('event', msg as CdpEvent);
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.out.write(JSON.stringify({ id, method, params, sessionId }) + '\0', (err) => err && reject(err));
    });
  }

  close(err: Error) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.emit('close');
  }
}
