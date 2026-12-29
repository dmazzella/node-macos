import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const distDir = resolve(import.meta.dirname, "..", "dist");

function rewriteDtsFiles(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      rewriteDtsFiles(full);
    } else if (entry.endsWith(".d.ts")) {
      const src = readFileSync(full, "utf8");
      const rewritten = src.replace(/(from\s+["']\.\.?\/[^"']+\.)ts(["'])/g, "$1js$2");
      if (rewritten !== src) {
        writeFileSync(full, rewritten, "utf8");
      }
    }
  }
}

rewriteDtsFiles(distDir);

const cliBin = join(distDir, "cli", "index.js");
if (existsSync(cliBin)) {
  try {
    chmodSync(cliBin, 0o755);
  } catch {
    // Non-POSIX FS; ignore.
  }
}
