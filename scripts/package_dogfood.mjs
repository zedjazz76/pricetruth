// Builds dist-prod/ and packages it as pricetruth-dogfood-v<version>.zip with a single top-level
// folder pricetruth-dogfood-v<version>/ so extracting on Windows yields one folder to "Load unpacked".
// Uses the system zip/unzip when available, otherwise a built-in pure-Node ZIP writer (no new deps).
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { deflateRawSync } from "node:zlib";

const root = process.cwd();
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const folder = "pricetruth-dogfood-v" + version;
const zipPath = join(root, folder + ".zip");
const stage = join(root, ".dogfood-stage");

execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--prod"], { stdio: "inherit" });

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, folder), { recursive: true });
cpSync(join(root, "dist-prod"), join(stage, folder), { recursive: true });
rmSync(zipPath, { force: true });

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const hasZip = spawnSync("zip", ["-v"], { stdio: "ignore" }).status === 0;
if (hasZip) {
  execFileSync("zip", ["-X", "-r", "-q", zipPath, folder], { cwd: stage, stdio: "inherit" });
} else {
  // Minimal ZIP (deflate) writer.
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc32 = (buf) => {
    let c = ~0;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return ~c >>> 0;
  };
  const files = walk(join(stage, folder)).sort();
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = Buffer.from(relative(stage, f).split("\\").join("/"), "utf8");
    const data = readFileSync(f);
    const comp = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, comp);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(zipPath, Buffer.concat([...locals, cd, end]));
}
rmSync(stage, { recursive: true, force: true });
console.log("packaged " + relative(root, zipPath) + " (" + statSync(zipPath).size + " B) using " + (hasZip ? "zip" : "built-in Node zip writer"));
