import { open, realpath } from "node:fs/promises";
import { isPathInside } from "../qq-output-policy.js";

// The protocol side converts QQ SILK to WAV. Read only its header here,
// without loading an ASR model or running a decoder on the phone.
export function pcmWavDuration(header, size) {
  if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE"
    || header.length < 44 || header.readUInt32LE(4) + 8 !== size) return 0;
  let bytesPerSecond = 0;
  for (let offset = 12; offset + 8 <= header.length;) {
    const chunk = header.toString("ascii", offset, offset + 4);
    const length = header.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > size) return 0;
    if (chunk === "fmt ") {
      if (length < 16 || offset + 16 > header.length || header.readUInt16LE(offset) !== 1) return 0;
      const channels = header.readUInt16LE(offset + 2);
      const rate = header.readUInt32LE(offset + 4);
      if (![1, 2].includes(channels) || rate < 8000 || rate > 48000 || header.readUInt16LE(offset + 14) !== 16) return 0;
      bytesPerSecond = channels * rate * 2;
      if (header.readUInt32LE(offset + 8) !== bytesPerSecond) return 0;
    }
    if (chunk === "data") return bytesPerSecond && offset + length === size ? length / bytesPerSecond : 0;
    offset += length + length % 2;
  }
  return 0;
}

export function canAttachQqVoice({ agent, models, event, direct, busy, text }) {
  // Group interest, commands and in-flight fusion need text before a new
  // turn can start. Only ordinary, directly addressed voice clips bypass ASR.
  return Boolean(agent.modelCatalog && direct && !busy && !text.startsWith("/")
    && event.contentContext?.media?.audios?.length === 1
    && event.contentContext.media.audios[0].file
    && !event.replyContext?.contentContext?.media?.audios?.length
    && models?.find((item) => item.model === agent.model)?.inputModalities?.includes("audio"));
}

export async function prepareQqNativeVoice({ event, inputDir, fetchVoice, maxSeconds }) {
  try {
    const candidate = event.contentContext.media.audios[0];
    const path = await fetchVoice(candidate, { outputDir: inputDir });
    return await validateNativeAudio(path, inputDir, maxSeconds);
  } catch {
    return null;
  }
}

export async function validateNativeAudio(filePath, inputDir, maxSeconds) {
  try {
    const path = await realpath(filePath);
    if (!isPathInside(path, await realpath(inputDir)) || !path.endsWith(".wav")) return null;
    const file = await open(path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 6 * 1024 * 1024) return null;
      const header = Buffer.alloc(4096);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const seconds = pcmWavDuration(header.subarray(0, bytesRead), stat.size);
      return seconds > 0 && seconds <= maxSeconds ? path : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
