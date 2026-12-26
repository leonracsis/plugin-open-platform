import { GoogleAuth } from 'google-auth-library';

const SPEECH_URL = 'https://speech.googleapis.com/v1/speech:recognize';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const MAX_AUDIO_BYTES = 128 * 1024;
export const MAX_TRANSCRIBE_BODY_BYTES = 180 * 1024;
export const SPEECH_LANGUAGES = Object.freeze({
  en: 'en-US', es: 'es-ES', fr: 'fr-FR', nl: 'nl-NL',
  fil: 'fil-PH', pt: 'pt-PT', zh: 'cmn-Hans-CN', ja: 'ja-JP',
});

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// The TOC gives the decoded duration even when an Ogg page contains many packets.
function opusPacketSamples(packet) {
  if (packet.length < 1) throw invalid('Invalid Opus packet');
  const configuration = packet[0] >> 3;
  const frameSamples = configuration < 12 ? [480, 960, 1920, 2880][configuration & 3]
    : configuration < 16 ? [480, 960][configuration & 1]
      : [120, 240, 480, 960][configuration & 3];
  const code = packet[0] & 3;
  if (code === 3 && packet.length < 2) throw invalid('Invalid Opus packet');
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 63 : 2;
  const samples = frameSamples * frames;
  if (!frames || samples > 5760) throw invalid('Invalid Opus packet duration');
  return samples;
}

function validTags(packet) {
  if (packet.length < 16 || packet.toString('ascii', 0, 8) !== 'OpusTags') return false;
  const vendorEnd = 12 + packet.readUInt32LE(8);
  if (vendorEnd + 4 > packet.length) return false;
  const comments = packet.readUInt32LE(vendorEnd);
  let offset = vendorEnd + 4;
  if (comments > packet.length / 4) return false;
  for (let index = 0; index < comments; index++) {
    if (offset + 4 > packet.length) return false;
    const length = packet.readUInt32LE(offset);
    offset += 4 + length;
    if (offset > packet.length) return false;
  }
  return true; // Ogg Opus permits padding after the comment list.
}

// Validate a single, bounded Ogg Opus logical stream; granules use 48 kHz ticks.
export function validateOggOpus(audio) {
  if (!Buffer.isBuffer(audio) || audio.length > MAX_AUDIO_BYTES) throw invalid('Audio too large', 413);
  let offset = 0;
  let page = 0;
  let serial;
  let packetIndex = 0;
  let pending = [];
  let pendingBytes = 0;
  let preSkip = 0;
  let decoded = 0n;
  let lastGranule = 0n;
  let lastPacketSamples = 0;
  let ended = false;
  while (offset < audio.length) {
    if (ended || offset + 27 > audio.length || audio.toString('ascii', offset, offset + 4) !== 'OggS' ||
        audio[offset + 4] !== 0) throw invalid('Invalid Ogg Opus audio');
    const flags = audio[offset + 5];
    const count = audio[offset + 26];
    if ((flags & ~7) || count < 1 || offset + 27 + count > audio.length ||
        Boolean(flags & 1) !== Boolean(pendingBytes) ||
        Boolean(flags & 2) !== (page === 0)) throw invalid('Invalid Ogg Opus audio');
    const lengths = audio.subarray(offset + 27, offset + 27 + count);
    const size = lengths.reduce((sum, length) => sum + length, 0);
    const end = offset + 27 + count + size;
    if (end > audio.length || size < 1 || audio.readUInt32LE(offset + 18) !== page ||
        (serial !== undefined && serial !== audio.readUInt32LE(offset + 14))) throw invalid('Invalid Ogg Opus audio');
    serial = audio.readUInt32LE(offset + 14);
    // Ogg CRC-32, with the checksum field treated as zero.
    let crc = 0;
    for (let index = offset; index < end; index++) {
      const byte = index >= offset + 22 && index < offset + 26 ? 0 : audio[index];
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
    }
    if (audio.readUInt32LE(offset + 22) !== crc) throw invalid('Invalid Ogg checksum');
    const granule = audio.readBigUInt64LE(offset + 6);
    const headerBeforePage = packetIndex < 2;
    let bodyOffset = offset + 27 + count;
    let completedAudio = 0;
    for (const length of lengths) {
      pending.push(audio.subarray(bodyOffset, bodyOffset + length));
      pendingBytes += length;
      bodyOffset += length;
      if (pendingBytes > 64 * 1024) throw invalid('Invalid Ogg packet size');
      if (length === 255) continue;
      const packet = Buffer.concat(pending, pendingBytes);
      pending = [];
      pendingBytes = 0;
      if (packetIndex === 0) {
        if (page !== 0 || packet.length !== 19 || packet.toString('ascii', 0, 8) !== 'OpusHead' ||
            packet[8] !== 1 || packet[9] !== 1 || packet.readUInt32LE(12) !== 16000 || packet[18] !== 0) {
          throw invalid('Expected mono 16 kHz Ogg Opus');
        }
        preSkip = packet.readUInt16LE(10);
      } else if (packetIndex === 1) {
        if (!validTags(packet)) throw invalid('Invalid OpusTags');
      } else {
        lastPacketSamples = opusPacketSamples(packet);
        decoded += BigInt(lastPacketSamples);
        completedAudio++;
      }
      packetIndex++;
    }
    if (page === 0 && (packetIndex !== 1 || pendingBytes)) throw invalid('Invalid OpusHead page');
    if (headerBeforePage) {
      if (granule !== 0n || packetIndex > 2 || (page > 0 && packetIndex < 2 && !pendingBytes) ||
          (flags & 4)) throw invalid('Invalid Ogg header page');
    } else if (completedAudio > 0) {
      if (flags & 4) {
        if (granule > decoded || granule < decoded - BigInt(lastPacketSamples) || granule < lastGranule) {
          throw invalid('Invalid Ogg end trim');
        }
      } else if (granule !== decoded) throw invalid('Invalid Ogg granule');
      lastGranule = granule;
      if (granule > BigInt(preSkip) + 480000n) throw invalid('Recording exceeds 10 seconds', 413);
    } else if (!pendingBytes || granule !== 0xffffffffffffffffn) throw invalid('Invalid Ogg granule');
    ended = Boolean(flags & 4);
    if (ended && (end !== audio.length || pendingBytes || packetIndex < 3)) throw invalid('Invalid Ogg end page');
    offset = end;
    page++;
  }
  if (!ended || packetIndex < 3 || lastGranule <= BigInt(preSkip)) throw invalid('Audio is empty or incomplete');
  return Number(lastGranule - BigInt(preSkip)) / 48;
}

export function parseTranscription(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      typeof value.language !== 'string' || !Object.hasOwn(SPEECH_LANGUAGES, value.language) ||
      typeof value.audioBase64 !== 'string' ||
      value.audioBase64.length === 0 || value.audioBase64.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.audioBase64)) {
    throw invalid('Expected supported language and base64 Ogg Opus audio');
  }
  const audio = Buffer.from(value.audioBase64, 'base64');
  if (audio.toString('base64') !== value.audioBase64) throw invalid('Invalid base64 audio');
  const durationMs = validateOggOpus(audio);
  return { languageCode: SPEECH_LANGUAGES[value.language], audioBase64: value.audioBase64, durationMs };
}

export function createSpeechClient({ auth = new GoogleAuth({ scopes: [SCOPE] }),
  fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  async function accessToken() {
    let timeout;
    try {
      const token = await Promise.race([
        auth.getAccessToken(),
        new Promise((_resolve, reject) => {
          timeout = setTimeout(() => {
            const error = new Error('Speech authentication timed out');
            error.name = 'TimeoutError';
            reject(error);
          }, timeoutMs);
        }),
      ]);
      if (typeof token !== 'string' || !token) throw invalid('Speech credentials are unavailable', 503);
      return token;
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.status) throw error;
      throw invalid('Speech authentication failed', 502);
    } finally { clearTimeout(timeout); }
  }
  return async function transcribe({ languageCode, audioBase64 }) {
    const token = await accessToken();
    const response = await fetchImpl(SPEECH_URL, { method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ config: { encoding: 'OGG_OPUS', sampleRateHertz: 16000,
        languageCode }, audio: { content: audioBase64 } }),
      signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw invalid('Speech provider failed', 502);
    const result = await response.json();
    if (!Array.isArray(result.results)) throw invalid('Invalid speech provider response', 502);
    const parts = result.results.map((item) => item?.alternatives?.[0]?.transcript);
    if (parts.some((part) => typeof part !== 'string')) throw invalid('Invalid speech provider response', 502);
    return parts.join(' ').trim();
  };
}
