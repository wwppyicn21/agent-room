import { rmSync } from "node:fs";

// Runs before Playwright starts its web servers. The config itself must not
// remove the directory: workers reload it while SQLite still holds the files,
// which fails with EPERM on Windows.
rmSync("data/agent-room-e2e", { recursive: true, force: true });
