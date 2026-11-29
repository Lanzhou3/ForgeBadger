import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

const MAX_FRAME_BYTES = 16 * 1024 * 1024;

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** A JSON-RPC error returned by the agent, keeping its numeric code (e.g. -32000 auth required). */
export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpRpcError";
  }
}

/** ACP reserves -32000 for "authentication required". */
export const ACP_AUTH_REQUIRED_CODE = -32000;

export interface AcpClientHandlers {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (id: string | number, method: string, params: unknown) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onError?: (error: Error) => void;
}

export class AcpJsonRpcClient {
  private nextId = 1;
  private buffer = "";
  private closed = false;
  private stderrTail = "";
  private readonly pending = new Map<number, PendingRpc>();

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly handlers: AcpClientHandlers = {},
  ) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.handleStdoutChunk(chunk);
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000);
    });

    child.on("error", (err) => {
      this.rejectAll(err instanceof Error ? err : new Error(String(err)));
      this.handlers.onError?.(err instanceof Error ? err : new Error(String(err)));
    });

    child.on("exit", (code, signal) => {
      this.closed = true;
      const tail = this.stderrTail.trim();
      this.rejectAll(
        new Error(
          `ACP process exited (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail.slice(-300)}` : ""}`,
        ),
      );
      this.handlers.onExit?.(code, signal);
    });
  }

  get recentStderr(): string {
    return this.stderrTail;
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`ACP client is closed (${method})`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      this.writeLine(payload, (writeErr) => {
        if (writeErr) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(writeErr);
        }
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      }),
    );
  }

  respond(id: string | number, result: unknown): void {
    if (this.closed) return;
    this.writeLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  respondError(id: string | number, code: number, message: string, data?: unknown): void {
    if (this.closed) return;
    this.writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code, message, ...(data !== undefined ? { data } : {}) },
      }),
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(new Error("ACP client closed"));

    try {
      this.child.stdin.end();
    } catch {
      // ignore closed stdin
    }

    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        resolve();
      };
      this.child.once("exit", done);
      try {
        this.child.kill("SIGTERM");
      } catch {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        if (!settled) {
          try {
            this.child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 1500);
      killTimer.unref?.();
      const giveUpTimer = setTimeout(done, 2500);
      giveUpTimer.unref?.();
    });
  }

  private writeLine(line: string, cb?: (err?: Error) => void): void {
    try {
      this.child.stdin.write(`${line}\n`, "utf8", (err) => {
        cb?.(err ?? undefined);
      });
    } catch (error) {
      cb?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_FRAME_BYTES && this.buffer.indexOf("\n") < 0) {
      // A single frame this large is a broken agent; drop it rather than grow forever.
      this.buffer = "";
      return;
    }
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl < 0) break;
      const rawLine = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!rawLine) continue;
      this.handleFrame(rawLine);
    }
  }

  private handleFrame(rawLine: string): void {
    let parsed: Record<string, unknown>;
    try {
      const json = JSON.parse(rawLine) as unknown;
      if (!json || typeof json !== "object" || Array.isArray(json)) return;
      parsed = json as Record<string, unknown>;
    } catch {
      // Ignore stray non-JSON diagnostic output on stdout.
      return;
    }

    const hasId = typeof parsed.id === "number" || typeof parsed.id === "string";
    const hasMethod = typeof parsed.method === "string";

    if (hasId && !hasMethod) {
      const idNum = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
      const pending = this.pending.get(idNum);
      if (!pending) return;
      this.pending.delete(idNum);
      clearTimeout(pending.timer);
      if (parsed.error && typeof parsed.error === "object") {
        const errObj = parsed.error as Partial<JsonRpcErrorShape>;
        pending.reject(
          new AcpRpcError(
            typeof errObj.code === "number" ? errObj.code : -32603,
            typeof errObj.message === "string" ? errObj.message : "ACP RPC error",
            errObj.data,
          ),
        );
      } else {
        pending.resolve(parsed.result);
      }
      return;
    }

    if (hasId && hasMethod) {
      this.handlers.onRequest?.(parsed.id as string | number, parsed.method as string, parsed.params);
      return;
    }

    if (!hasId && hasMethod) {
      this.handlers.onNotification?.(parsed.method as string, parsed.params);
    }
  }

  private rejectAll(error: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}
