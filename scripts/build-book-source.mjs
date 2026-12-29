import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "booksource/src/integration.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: path.join(root, "src/utils/main/book-source.bundle.cjs"),
  alias: {
    "@shared": path.join(root, "booksource/src/shared"),
  },
  external: ["electron", "better-sqlite3"],
  logLevel: "info",
});