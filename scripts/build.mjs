import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// 脚本放在 scripts/ 下，统一切到仓库根目录，下面的相对路径才与调用位置无关。
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const BUNDLE = "dist/main.js";

/** 运行 esbuild 并捕获输出，用于写文件被拦截时改由本脚本落盘。 */
function runEsbuild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve({ code, output: Buffer.concat(chunks), stderr });
    });
  });
}

/** 通过 esbuild 命令行构建；写盘被拦截时退回 stdout + 自行写盘。 */
async function buildBundle() {
  const cli = fileURLToPath(
    new URL("../node_modules/esbuild/bin/esbuild", import.meta.url),
  );
  const args = [
    cli,
    "src/index.ts",
    "--bundle",
    "--platform=browser",
    "--format=esm",
    "--target=es2020",
    "--charset=utf8",
    "--external:@plugscape/sdk",
    "--legal-comments=none",
  ];

  const direct = await runEsbuild([...args, `--outfile=${BUNDLE}`]);
  if (direct.code === 0) return;
  if (!/Access is denied|Failed to write to output file/i.test(direct.stderr)) {
    process.stderr.write(direct.stderr);
    throw new Error(`esbuild 退出码 ${direct.code}`);
  }

  const piped = await runEsbuild(args);
  if (piped.code !== 0) {
    process.stderr.write(piped.stderr);
    throw new Error(`esbuild 退出码 ${piped.code}`);
  }
  await mkdir("dist", { recursive: true });
  await writeFile(BUNDLE, piped.output);
  console.log("esbuild 无法直接写文件，已由构建脚本落盘");
}

await buildBundle();
await mkdir("dist", { recursive: true });

await Promise.all([
  copyFile("plugin.json", "dist/plugin.json"),
  copyFile("LICENSE", "dist/LICENSE"),
]);

if (!existsSync(BUNDLE)) {
  throw new Error(`缺少构建产物 ${BUNDLE}`);
}

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const entry = manifest.entry ?? "main.js";
if (!existsSync(`dist/${entry}`)) {
  throw new Error(`清单入口 dist/${entry} 不存在`);
}

const size = (await readFile(BUNDLE)).byteLength;
console.log(`已构建 ${BUNDLE}（${size} 字节），插件版本 ${manifest.version}`);
