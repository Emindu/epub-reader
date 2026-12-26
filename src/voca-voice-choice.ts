export type StoryVoice = 'sf1' | 'sm3' | '';
const storyKey = 'read.voca.storyVoice';
export function getStoryVoice(): StoryVoice {
  const voice = localStorage.getItem(storyKey);
  return voice === 'sf1' || voice === 'sm3' ? voice : '';
}
export function setStoryVoice(voice: StoryVoice): void { localStorage.setItem(storyKey, voice); }
