import fs from "node:fs";

const FIRST_READ_BYTES = 2 * 1024 * 1024;
const NEWLINE = 0x0a;

interface Kept {
  seq: number;
  entry: unknown;
}

interface Machine {
  recent: Kept[];
  usedAt: string | null;
}

/** The machine a record is about: "" for the hub's own, which has no name in the log. */
function machineOf(record: Record<string, unknown>): string {
  const args = record.args as { node?: unknown } | null | undefined;
  return String(record.node || (record.tool && args?.node) || "");
}

/**
 * The newest records of audit.jsonl, overall and for each machine.
 *
 * The first read takes the last 2 MB of the file, later ones only what was added since, so a page
 * that polls costs little and one busy machine does not push out what is known of the others.
 */
export class AuditFeed {
  private readonly logPath: string | null;
  private readonly clean: (value: unknown) => unknown;
  private readonly limit: number;
  private recent: Kept[] = [];
  private machines = new Map<string, Machine>();
  private position = 0;
  private inode = 0;
  private seq = 0;

  constructor(
    logPath: string | null | undefined,
    clean: (value: unknown) => unknown,
    limit: number,
  ) {
    this.logPath = logPath ?? null;
    this.clean = clean;
    this.limit = limit;
  }

  /** Reads what was added to the log. Call it before the two below. */
  catchUp(): void {
    if (!this.logPath) return;
    try {
      const fd = fs.openSync(this.logPath, "r");
      try {
        const { size, ino } = fs.fstatSync(fd);
        if (size < this.position || ino !== this.inode) this.reset(ino);
        const skipped = size - this.position > FIRST_READ_BYTES;
        if (skipped) this.position = size - FIRST_READ_BYTES;

        const buf = Buffer.allocUnsafe(size - this.position);
        const chunk = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, this.position));
        // The last line may still be being written; the first may be the tail of one skipped.
        const end = chunk.lastIndexOf(NEWLINE) + 1;
        const start = skipped ? chunk.indexOf(NEWLINE) + 1 : 0;
        this.position += end;
        for (const line of chunk.toString("utf8", start, end).split("\n")) this.take(line);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // No log, or it cannot be read: there is nothing to show.
      this.reset(0);
    }
  }

  /**
   * Newest first: the last records overall, then older ones of one machine until it has as many of
   * its own. A machine can go by several names; the hub's own is also "".
   */
  list(machine: readonly string[] = []): unknown[] {
    const own = machine
      .flatMap((name) => this.machines.get(name)?.recent ?? [])
      .sort((a, b) => a.seq - b.seq)
      .slice(-this.limit);
    const oldest = this.recent[0]?.seq ?? 0;
    const older = own.filter((k) => k.seq < oldest);
    return [...older, ...this.recent].reverse().map((k) => k.entry);
  }

  /** When a tool was last called on a machine. */
  lastUsed(machine: readonly string[]): string | null {
    const times = machine.map((name) => this.machines.get(name)?.usedAt ?? "");
    return times.sort().at(-1) || null;
  }

  private reset(inode: number): void {
    this.recent = [];
    this.machines = new Map();
    this.position = 0;
    this.inode = inode;
  }

  private take(line: string): void {
    if (!line.trim()) return;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (!record || typeof record !== "object") return;

    const kept = { seq: ++this.seq, entry: this.clean(record) };
    this.push(this.recent, kept);

    const name = machineOf(record);
    const machine = this.machines.get(name) ?? { recent: [], usedAt: null };
    this.machines.set(name, machine);
    this.push(machine.recent, kept);
    if (record.tool && typeof record.ts === "string") machine.usedAt = record.ts;
  }

  private push(list: Kept[], kept: Kept): void {
    list.push(kept);
    if (list.length > this.limit) list.shift();
  }
}
