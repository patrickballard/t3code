// node photos.mjs <folder>: 1,500 files of 4 MB that begin like photos from a phone or a camera, in 15 folders. No Git repository.
import { randomFillSync } from "node:crypto";
import fs from "node:fs";
const root = process.argv[2];
const size = 4_000_000;
const noise = randomFillSync(Buffer.alloc(64_000_000));
const heads = {
  HEIC: Buffer.from("000000246674797068656963000000006d69663168656963", "hex"),
  JPG: Buffer.from("ffd8ffe13b0e45786966000049492a000800000009000f0102000600", "hex"),
};
let count = 0;
for (let folder = 0; folder < 15; folder++) {
  fs.mkdirSync(`${root}/2026-${String(folder).padStart(2, "0")}`, { recursive: true });
  for (let photo = 0; photo < 100; photo++) {
    const kind = photo % 2 ? "HEIC" : "JPG";
    const start = (count++ * 40_961) % (noise.length - size);
    fs.writeFileSync(`${root}/2026-${String(folder).padStart(2, "0")}/IMG_${1000 + photo}.${kind}`, Buffer.concat([heads[kind], noise.subarray(start, start + size - heads[kind].length)]));
  }
}
fs.writeFileSync(`${root}/readme.txt`, "photos\n");
console.log(`${count} photos, ${(count * size) / 1e9} GB`);
