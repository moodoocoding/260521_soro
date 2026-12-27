import { cp, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = new URL("../", import.meta.url);
const output = new URL("public/", root);
// Only the reviewed, empty template may be published, even if someone saves a roster over it.
const template=fileURLToPath(new URL("asset/roster-template.xlsx",root));
if (createHash("sha256").update(await readFile(template)).digest("hex") !==
    "47e360f290825e02ff352b2a5d5e7fb7c008637bb19a0f61b8a62c8a428b1ecd") {
  throw new Error("배포용 엑셀 양식이 변경되었습니다. 학생 자료가 없는 빈 원본을 확인하세요.");
}
await mkdir(output, { recursive: true });
// Publish an allowlist. Server modules, tests and credentials are never static files.
for (const file of ["index.html", "style.css", "app.js", "school-ui.js", "school-import.mjs", "school-reader.js", "firebase-backend.js", "asset"]) {
  await cp(new URL(file, root), new URL(file, output), {
    recursive: true,
    filter: src => !/\.(xlsx?|xlsm|csv)$/i.test(src) || src === template
  });
}
// Read Excel in an isolated browser worker. No workbook or external CDN is needed at runtime.
for (const file of ["xlsx.full.min.js", "LICENSE"]) {
  await cp(new URL("node_modules/xlsx/dist/" + file, root), new URL("sheetjs/" + file, output));
}
console.log(`Static site built: ${fileURLToPath(output)}`);
