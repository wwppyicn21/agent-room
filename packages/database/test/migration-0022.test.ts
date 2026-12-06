import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";

const source = join(import.meta.dirname, "..", "drizzle");

function migrationsThrough0021(): string {
  const folder = mkdtempSync(join(tmpdir(), "room-0021-"));
  const journal = JSON.parse(readFileSync(join(source, "meta", "_journal.json"), "utf8"));
  journal.entries = journal.entries.filter(
    (entry: { tag: string }) => entry.tag <= "0021_skill_version_metadata",
  );
  cpSync(join(source, "meta"), join(folder, "meta"), { recursive: true });
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  for (const file of readdirSync(source)) {
    if (/^00(0\d|1\d|2[01])_.*\.sql$/.test(file)) cpSync(join(source, file), join(folder, file));
  }
  return folder;
}

describe("0022 finding idempotency migration", () => {
  it("applies on a database that stopped at 0021 and is idempotent on restart", () => {
    const folder = migrationsThrough0021();
    const path = join(mkdtempSync(join(tmpdir(), "room-db-")), "room.db");
    const sqlite = new Database(path);
    migrate(drizzle(sqlite), { migrationsFolder: folder });
    expect(
      sqlite
        .prepare(
          "select name from pragma_table_info('task_findings') where name = 'idempotency_key'",
        )
        .get(),
    ).toBeUndefined();
    sqlite.close();

    for (let round = 0; round < 2; round += 1) {
      const handle = openDatabase({ path, migrationsFolder: source });
      const columns = handle.sqlite.prepare("pragma table_info(task_findings)").all() as {
        name: string;
      }[];
      expect(columns.some((column) => column.name === "idempotency_key")).toBe(true);
      const index = handle.sqlite
        .prepare(
          "select name from sqlite_master where type = 'index' and name = 'task_findings_idem_uq'",
        )
        .get();
      expect(index).toBeTruthy();
      handle.close();
    }
    rmSync(folder, { recursive: true, force: true });
  });
});
