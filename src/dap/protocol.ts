// ============================================================================
// Minimal Zero-Dependency Debug Adapter Protocol (DAP) Framing & Types
// Implements standard Content-Length JSON messaging over Node streams.
// ============================================================================

export interface DapMessage {
  seq: number;
  type: 'request' | 'response' | 'event';
}

export interface DapRequest extends DapMessage {
  type: 'request';
  command: string;
  arguments?: Record<string, any>;
}

export interface DapResponse extends DapMessage {
  type: 'response';
  request_seq: number;
  success: boolean;
  command: string;
  message?: string;
  body?: Record<string, any>;
}

export interface DapEvent extends DapMessage {
  type: 'event';
  event: string;
  body?: Record<string, any>;
}

export function encodeDapMessage(message: DapResponse | DapEvent | DapRequest): Buffer {
  const json = JSON.stringify(message);
  const byteLen = Buffer.byteLength(json, 'utf8');
  return Buffer.from(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
}

export class DapStreamReader {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly onMessage: (msg: DapRequest) => void;
  private readonly onError?: (err: Error) => void;

  constructor(
    private readonly stream: NodeJS.ReadableStream,
    onMessage: (msg: DapRequest) => void,
    onError?: (err: Error) => void
  ) {
    this.onMessage = onMessage;
    this.onError = onError;
    this.stream.on('data', this.handleData);
  }

  private handleData = (chunk: Buffer | string): void => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    this.buffer = Buffer.concat([this.buffer, buf]);
    this.drain();
  };

  private drain(): void {
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;

      const headerRaw = this.buffer.slice(0, headerEnd).toString('ascii');
      const match = headerRaw.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        this.onError?.(new Error(`Invalid DAP header: ${headerRaw}`));
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }

      const contentLength = parseInt(match[1], 10);
      const totalLength = headerEnd + 4 + contentLength;
      if (this.buffer.length < totalLength) return;

      const bodyRaw = this.buffer.slice(headerEnd + 4, totalLength).toString('utf8');
      this.buffer = this.buffer.slice(totalLength);

      try {
        const msg = JSON.parse(bodyRaw) as DapRequest;
        if (msg && msg.type === 'request') {
          this.onMessage(msg);
        }
      } catch (err: any) {
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  public dispose(): void {
    this.stream.off('data', this.handleData);
  }
}
