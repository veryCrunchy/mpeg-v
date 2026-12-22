export interface Sound {
  /** One channel, from -1 to 1. */
  samples: Float32Array;
  rate: number;
}

/**
 * A file's sound mixed to one channel at a low sample rate: enough to draw it and to show
 * what a waveform video will look like, at a fraction of the memory. The converter draws
 * its spectrum from sound at 16 kHz, so that is the rate kept.
 */
export async function quietCopy(file: File, rate = 16_000): Promise<Sound> {
  if (file.size > 60 * 1024 * 1024) throw new Error("Too large to preview.");
  const Offline = window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  // Decoding resamples to the context's rate; nothing is ever rendered with it.
  const buffer = await new Offline(1, 1, rate).decodeAudioData(await file.arrayBuffer());
  // Decoding keeps every channel. The converter draws their average, so only that is held on to.
  const samples = buffer.getChannelData(0), channels = buffer.numberOfChannels;
  for (let channel = 1; channel < channels; channel++) {
    const more = buffer.getChannelData(channel);
    for (let index = 0; index < samples.length; index++) samples[index]! += more[index]!;
  }
  if (channels > 1) for (let index = 0; index < samples.length; index++) samples[index]! /= channels;
  return { samples, rate: buffer.sampleRate };
}

/** The loudest level in each of `count` equal stretches, from 0 to 1. */
export function peaks(samples: Float32Array, count: number) {
  const result = new Float32Array(count);
  const span = samples.length / count;
  for (let index = 0; index < count; index++) {
    let top = 0;
    const end = Math.min(samples.length, Math.ceil((index + 1) * span));
    // Every few samples is plenty for a picture this small.
    const stride = Math.max(1, Math.floor(span / 200));
    for (let at = Math.floor(index * span); at < end; at += stride) {
      const level = Math.abs(samples[at]!);
      if (level > top) top = level;
    }
    result[index] = top;
  }
  return result;
}
