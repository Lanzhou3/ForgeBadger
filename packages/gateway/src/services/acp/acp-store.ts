import fs from "node:fs";
import path from "node:path";

import type { AcpSessionRecord } from "./acp-session-state.js";

const ID_PATTERN = /^[0-9a-f-]{36}$/i;

/**
 * One JSON file per ACP session under the Gateway state directory, so
 * conversations survive restarts and can be resumed. Writes are atomic
 * (temp file + rename) and owner-only, since transcripts can hold code.
 */
export class AcpSessionStore {
  constructor(private readonly dir: string) {}

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private fileFor(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid ACP session id: ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  loadAll(): AcpSessionRecord[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    const records: AcpSessionRecord[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")) as AcpSessionRecord;
        if (parsed && parsed.version === 1 && typeof parsed.id === "string" && Array.isArray(parsed.timeline)) {
          records.push(parsed);
        }
      } catch {
        // A torn or foreign file must not block the rest of the history.
      }
    }
    return records;
  }

  save(record: AcpSessionRecord): void {
    this.ensureDir();
    const target = this.fileFor(record.id);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  remove(id: string): void {
    try {
      fs.rmSync(this.fileFor(id), { force: true });
    } catch {
      // already gone
    }
  }
}
