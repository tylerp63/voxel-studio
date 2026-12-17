// One frame range of a Minecraft short, with the same settings as the engine's scripts/mcshort/render_final.mjs.
//   node render_shot.mjs <engine> <slug> <stage folder> <first> <last> <frames in the video> <width> <clean 0|1> <out.mp4>
// Run by studio/shots.py, which checks the graphics card first and the result afterwards.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const [engine, slug, stageDir, first, last, frames, width, clean, out] = process.argv.slice(2);
const { bundle } = await import(pathToFileURL(path.join(engine, "scripts/lib/bundle.mjs")));
const { renderMedia, selectComposition } = createRequire(path.join(engine, "package.json"))("@remotion/renderer");

const cfg = JSON.parse(fs.readFileSync(path.join(engine, "projects", slug, "anim/project.json"), "utf8"));
const publicDir = path.join(engine, "public");
const browserExecutable = process.env.CHROME_PATH || process.env.REMOTION_CHROME
  || ["C:/Program Files/Google/Chrome/Application/chrome.exe"].find((f) => fs.existsSync(f));
const chromiumOptions = { gl: process.env.REMOTION_GL || "angle" };
const inputProps = { base: path.relative(publicDir, stageDir).replace(/\\/g, "/"), captions: clean !== "1" };
const serveUrl = await bundle({ entryPoint: path.join(engine, "src/index.ts"), publicDir });
const composition = await selectComposition({ serveUrl, id: cfg.comp60, inputProps, browserExecutable, chromiumOptions });
if (composition.durationInFrames !== Number(frames)) {
  console.error(`the scene is now ${composition.durationInFrames} frames long, the finished video has ${frames}`);
  process.exit(1);
}
let shown = -1;
const render = (concurrency) => renderMedia({
  composition, serveUrl, codec: "h264", outputLocation: out, inputProps, frameRange: [Number(first), Number(last)],
  scale: Number(width) / composition.width, muted: true, concurrency, crf: 16, browserExecutable, chromiumOptions, timeoutInMilliseconds: 240000,
  onProgress: ({ progress }) => { if (progress - shown >= 0.01) { shown = progress; console.log(`progress ${progress.toFixed(3)}`); } },
});
try { await render(2); } catch (e) {
  console.log(`retrying: ${String(e.message || e).slice(0, 200)}`);
  shown = -1;
  await render(1);
}
process.exit(0);
