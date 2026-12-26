export const vocaStyles = {
  Original: { speed: 1, pause: 0 },
  Audiobook: { speed: 0.96, pause: 0.20 },
  Article: { speed: 1, pause: 0.12 },
  Study: { speed: 0.90, pause: 0.28 },
  News: { speed: 1.04, pause: 0.08 },
  Focus: { speed: 1, pause: 0.06 },
  Bedtime: { speed: 0.86, pause: 0.32 },
} as const;

export type VocaStyle = keyof typeof vocaStyles;
const key = 'read.voca.narration';

export function getVocaStyle(): VocaStyle {
  const value = localStorage.getItem(key) || '';
  return Object.prototype.hasOwnProperty.call(vocaStyles, value) ? value as VocaStyle : 'Original';
}

export function setVocaStyle(style: VocaStyle): void {
  localStorage.setItem(key, style);
}

type Samples = {
  audio: Float32Array;
  sampleRate: number;
  spoken?: Array<[number, number]>;
  tokenStarts?: number[];
};

export function paceVoca<T extends Samples>(samples: T, text: string, style: VocaStyle): T {
  const { pause } = vocaStyles[style];
  if (!pause || !samples.audio.length) return samples;
  const words = Array.from(text.matchAll(/\S+/gu));
  const rate = samples.sampleRate;
  const edits: Array<{ at: number; length: number }> = [];
  if (samples.spoken?.length === words.length) {
    for (let i = 0; i < words.length - 1; i++) {
      const end = words[i].index + words[i][0].length;
      const separator = text.slice(end, words[i + 1].index);
      const mark = words[i][0].replace(/["'”’)\]}]+$/u, '');
      const paragraph = /\n\s*\n/u.test(separator);
      const clause = /[;:]$/u.test(mark);
      if (!paragraph && !clause) continue;
      const last = samples.spoken[i][1];
      const next = samples.spoken[i + 1][0];
      const length = Math.round(rate * ((paragraph ? pause * 2 : pause) - (next - last)));
      const at = Math.round(rate * (last + next) / 2);
      if (length > 0 && at > (edits[edits.length - 1]?.at ?? 0) && at < samples.audio.length) edits.push({ at, length });
    }
  }
  const end = text.trimEnd().replace(/["'”’)\]}]+$/u, '');
  if (/[.!?…]$/u.test(end)) {
    const spokenEnd = samples.spoken?.[samples.spoken.length - 1]?.[1];
    const gap = Number.isFinite(spokenEnd) ? Math.max(0, samples.audio.length / rate - spokenEnd!) : 0;
    const length = Math.round(rate * (pause - gap));
    if (length > 0) edits.push({ at: samples.audio.length, length });
  }
  if (!edits.length) return samples;
  const shift = (time: number) => time + edits.reduce((sum, edit) => sum + (edit.at < samples.audio.length && time * rate >= edit.at ? edit.length / rate : 0), 0);
  const audio = new Float32Array(samples.audio.length + edits.reduce((sum, edit) => sum + edit.length, 0));
  let source = 0;
  let target = 0;
  for (const {at, length} of edits) {
    audio.set(samples.audio.subarray(source, at), target);
    target += at - source + length;
    source = at;
  }
  audio.set(samples.audio.subarray(source), target);
  return {
    ...samples, audio,
    spoken: samples.spoken?.map(([start, end]) => [shift(start), shift(end)]),
    tokenStarts: samples.tokenStarts?.map(shift),
  };
}
