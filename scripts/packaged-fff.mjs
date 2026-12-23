// Loads the patched fff from an app.asar inside Electron, the way the desktop app's server does.
// node packaged-fff.mjs <checkout> <new empty folder>. Packs the installed package and its dependency closure.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [checkout, folder] = process.argv.slice(2).map((value) => path.resolve(value));
const electronVersion = JSON.parse(readFileSync(path.join(checkout, "apps/desktop/package.json"), "utf8")).dependencies.electron;
mkdirSync(folder, { recursive: true });
writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "packaged-fff", private: true }));
const shell = process.platform === "win32";
execFileSync("npm", ["install", "--no-audit", "--no-fund", `electron@${electronVersion}`, "@electron/asar@4.3.0"], { cwd: folder, stdio: ["ignore", "ignore", "inherit"], shell });
const electronFolder = path.join(folder, "node_modules/electron");
if (!existsSync(path.join(electronFolder, "path.txt"))) execFileSync(process.execPath, ["install.js"], { cwd: electronFolder, stdio: "inherit" });
const electron = path.join(electronFolder, "dist", readFileSync(path.join(electronFolder, "path.txt"), "utf8").trim());

// fff-node, ffi-rs and the native package each of them loads here.
const app = path.join(folder, "app");
const copy = (from) => {
  const scope = path.basename(path.dirname(from));
  const to = path.join(app, "node_modules", scope.startsWith("@") ? scope : "", path.basename(from));
  if (!existsSync(to)) cpSync(realpathSync(from), to, { recursive: true, dereference: true });
};
const siblings = (packageFolder) => {
  let root = path.dirname(realpathSync(packageFolder));
  if (path.basename(root).startsWith("@")) root = path.dirname(root);
  return readdirSync(root).filter((name) => !name.startsWith(".")).flatMap((name) => name.startsWith("@") ? readdirSync(path.join(root, name)).map((inner) => path.join(root, name, inner)) : [path.join(root, name)]);
};
const fff = path.join(checkout, "apps/server/node_modules/@ff-labs/fff-node");
for (const sibling of siblings(fff)) { copy(sibling); if (path.basename(sibling) === "ffi-rs") siblings(sibling).forEach(copy); }
writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "t3code-probe", version: "0.0.0" }));

const asarFile = path.join(folder, "resources/app.asar");
mkdirSync(path.dirname(asarFile), { recursive: true });
const { createPackageWithOptions } = await import(createRequire(path.join(folder, "package.json")).resolve("@electron/asar").replace(/^([A-Z]:)/i, "file:///$1"));
await createPackageWithOptions(app, asarFile, { dot: true, unpack: "**/*.{node,so,dll,dylib}" });

const project = path.join(folder, "project");
mkdirSync(path.join(project, "src/deep"), { recursive: true });
writeFileSync(path.join(project, "src/deep/needle.ts"), "export const answer = 42;\n");
writeFileSync(path.join(project, "photo.jpg"), Buffer.from([0xff, 0xd8, 0, 1, 2]));
const probe = `
const { createRequire } = await import("node:module");
const { pathToFileURL } = await import("node:url");
const { readFileSync } = await import("node:fs");
const [entry, basePath] = process.argv.slice(1);
const { FileFinder } = await import(pathToFileURL(entry).href);
const required = createRequire(entry)(entry);
const ok = (result) => { if (!result.ok) throw new Error(result.error); return result.value; };
const paths = ok(FileFinder.create({ basePath, disableMmapCache: true, disableContentIndexing: true, enableHomeDirScanning: true, enableFsRootScanning: true }));
ok(await paths.waitForScan(15000));
const names = ok(await paths.fileSearchAsync("src/{*,*/**/*}", { pageSize: 5 })).items.map((item) => item.relativePath);
ok(await paths.scanFilesAsync()); ok(await paths.waitForScan(15000));
paths.destroy();
const contents = ok(FileFinder.create({ basePath, disableMmapCache: true }));
ok(await contents.waitForIndexReady(15000));
const lines = ok(await contents.grepAsync("answer", { mode: "plain" })).items.map((item) => item.relativePath + ":" + item.lineNumber);
contents.destroy();
const native = process.report.getReport().sharedObjects.filter((file) => /fff|ffi-rs/.test(file)).map((file) => file.replaceAll("\\\\", "/").split("/resources/")[1] ?? file);
console.log(JSON.stringify({ platform: process.platform + "-" + process.arch, electron: process.versions.electron, node: process.versions.node, fff: JSON.parse(readFileSync(entry.replace(/dist.index\\.js$/, "package.json"), "utf8")).version, sameModuleForRequireAndImport: required.FileFinder === FileFinder, names, lines, native }));
`;
const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "" };
delete env.ELECTRON_NO_ASAR; delete env.NODE_OPTIONS;
console.log(execFileSync(electron, ["--no-global-search-paths", "--input-type=module", "--eval", probe, path.join(asarFile, "node_modules/@ff-labs/fff-node/dist/index.js"), project], { env, timeout: 60_000 }).toString().trim());
