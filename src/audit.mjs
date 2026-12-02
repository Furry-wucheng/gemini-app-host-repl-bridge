import fs from "node:fs";
import path from "node:path";

export class AuditLogger {
  constructor(stateDir, enabled = true) {
    this.enabled = enabled && Boolean(stateDir);
    this.logPath = stateDir ? path.join(stateDir, "audit.jsonl") : null;
  }

  write(entry) {
    if (!this.enabled || !this.logPath) return;
    try {
      const record = {
        ts: new Date().toISOString(),
        ...entry,
      };
      fs.appendFileSync(this.logPath, JSON.stringify(record) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // Never break tool execution due to audit log I/O issues
    }
  }
}
