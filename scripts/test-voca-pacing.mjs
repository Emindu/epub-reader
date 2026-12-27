import assert from 'node:assert/strict';
import {paceVoca} from '../src/voca-pacing.ts';

const text = 'Wait, “is this right?” asked Sam; he said “later” — then…';
const words = [...text.matchAll(/\S+/gu)];
const spoken = words.map((_, i) => [i * 0.25, i * 0.25 + 0.15]);
const input = {audio:new Float32Array(4_000), sampleRate:1_000, spoken, tokenStarts:[0, 4]};
const paced = paceVoca(input, text, 'Audiobook');
const gapAfter = word => {
  const i = words.findIndex(match => match[0] === word);
  return paced.spoken[i + 1][0] - paced.spoken[i][1];
};

assert.ok(gapAfter('Wait,') >= 0.075, 'comma gets a light pause');
assert.ok(gapAfter('Sam;') >= 0.169, 'semicolon gets a clause pause');
assert.ok(gapAfter('right?”') >= 0.259, 'question mark gets a longer pause');
assert.ok(gapAfter('said') >= 0.029, 'opening quote gets a light lead-in');
assert.ok(gapAfter('“later”') >= 0.039, 'closing quote gets a light cadence');
assert.ok(paced.audio.length > input.audio.length, 'terminal ellipsis adds a trailing breath');
assert.deepEqual(input.spoken, spoken, 'the original timing remains untouched');
const original = paceVoca(input, text, 'Original');
assert.ok(original.spoken[words.findIndex(match => match[0] === 'right?”') + 1][0]
  - original.spoken[words.findIndex(match => match[0] === 'right?”')][1] >= 0.155,
  'Original style still gives questions a restrained pause');
const plain = {audio:new Float32Array(1_000),sampleRate:1_000,spoken:[[0,0.2],[0.25,0.45]]};
assert.equal(paceVoca(plain, 'plain words', 'Original'), plain, 'plain text is unchanged');
console.log('Tiny Voca punctuation and quotation pacing passed');
