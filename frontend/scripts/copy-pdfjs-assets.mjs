import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const pdfjsRoot = path.resolve(rootDir, "node_modules", "pdfjs-dist");
const targetRoot = path.resolve(rootDir, "public", "pdfjs");

if (!fs.existsSync(pdfjsRoot)) {
  process.exit(0);
}

fs.mkdirSync(targetRoot, { recursive: true });

const workerSrc = path.join(pdfjsRoot, "build", "pdf.worker.min.mjs");
const workerDst = path.join(targetRoot, "pdf.worker.min.mjs");
if (fs.existsSync(workerSrc)) {
  fs.copyFileSync(workerSrc, workerDst);
}

for (const dirName of ["cmaps", "standard_fonts"]) {
  const srcDir = path.join(pdfjsRoot, dirName);
  const dstDir = path.join(targetRoot, dirName);
  if (fs.existsSync(srcDir) && !fs.existsSync(dstDir)) {
    fs.cpSync(srcDir, dstDir, { recursive: true });
  }
}
