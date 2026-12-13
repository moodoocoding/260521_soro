import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const output = new URL("public/", root);
await mkdir(output, { recursive: true });
// Publish an allowlist. Server modules, tests and credentials are never static files.
for (const file of ["index.html", "style.css", "app.js", "school-ui.js", "firebase-backend.js", "asset"]) {
  await cp(new URL(file, root), new URL(file, output), { recursive: true });
}
console.log(`Static site built: ${fileURLToPath(output)}`);
