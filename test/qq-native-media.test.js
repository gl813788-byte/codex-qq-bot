import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canAttachQqVoice, prepareQqNativeVoice } from "../src/app/qq-native-audio.js";
import { prepareQqVideoInput, videoSampleWindows } from "../src/app/qq-video-input.js";
import { executeQqMediaAnalyzeTool } from "../src/app/qq-media-tool.js";

const agent = { model: "multimodal", modelCatalog: true };
const models = [{ model: agent.model, inputModalities: ["text", "image", "audio"] }];
const event = { contentContext: { media: { audios: [{ file: "clip" }] } } };
const wav = Buffer.from("524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000", "hex");

async function input(t) {
  const dir = await mkdtemp(join(tmpdir(), "qq-native-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("voice input requires the active model's audio capability and a direct, standalone request", async (t) => {
  const base = { agent, models, event, direct: true, text: "[语音]" };
  assert.equal(canAttachQqVoice(base), true);
  for (const patch of [{ direct: false }, { busy: true }, { text: "/转文字" }, { models: [] },
    { agent: { ...agent, modelCatalog: false } }]) assert.equal(canAttachQqVoice({ ...base, ...patch }), false);
  const inputDir = await input(t);
  const path = join(inputDir, "record.wav");
  await writeFile(path, wav);
  const options = { event, inputDir, maxSeconds: 10, fetchVoice: async () => path };
  assert.equal(await prepareQqNativeVoice(options), path);
  assert.equal(await prepareQqNativeVoice({ ...options, maxSeconds: 0 }), null);
  assert.equal(await prepareQqNativeVoice({ ...options, inputDir: await input(t) }), null);
  await writeFile(path, "invalid");
  assert.equal(await prepareQqNativeVoice(options), null);
  const result = await executeQqMediaAnalyzeTool({ selector: "audio-1" }, {
    nativeVoiceFile: "clip", candidates: { audios: [{ selector: "audio-1", file: "clip" }] }
  });
  assert.match(result.reply, /原生音频/);
});

test("video preview uses bounded paired samples and no ASR, preserves time ranges and file cache", async (t) => {
  const inputDir = await input(t);
  assert.deepEqual(videoSampleWindows(35), [{ from: 0, to: 35 }]);
  const windows = [];
  const state = { files: new Map() };
  const options = {
    inputDir, agent, models, direct: true, state,
    candidate: { source: "current", kind: "qq_video", file: "video", selector: "video-1" },
    fetchVideo: async () => {
      const path = join(inputDir, "video.mp4");
      await writeFile(path, "fixture");
      return path;
    },
    runtime: {
      status: async () => ({ video: true }),
      probe: async () => ({ hasAudio: true, hasVideo: true, durationSeconds: 600 }),
      storyboard: async (_, { from, to, outputDir }) => {
        windows.push([from, to]);
        await mkdir(outputDir);
        const path = join(outputDir, "frame.jpg");
        await writeFile(path, Buffer.from("ffd8ffe0ffd9", "hex"));
        return { sheets: [{ path }] };
      },
      extractAudio: async (_, { outputPath, pcm }) => {
        assert.equal(pcm, true);
        await writeFile(outputPath, wav);
        return { path: outputPath };
      }
    }
  };
  assert.equal(await prepareQqVideoInput({ ...options, models: [] }), null);
  const video = await prepareQqVideoInput(options);
  assert.equal(video?.audioPaths.length, 3);
  assert.equal(video.imagePaths.length, 3);
  assert.match(video.prompt, /570.0–600.0/);
  assert.deepEqual(windows, [[0, 30], [285, 315], [570, 600]]);
  assert.equal(state.files.get("video"), join(inputDir, "video.mp4"));
});
