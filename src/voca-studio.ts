import './voca-studio.css';
import type { StoryVoice, VocaVoice } from './voca';
import { getVocaStyle, setVocaStyle, vocaStyles, type VocaStyle } from './voca-pacing';

export function installVocaStudio(voice: () => VocaVoice, stopReading: () => void, onVoiceChange?: () => void): void {
  const voiceSelect = document.querySelector('#tts-voice');
  if (!voiceSelect) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tts-voice';
  button.textContent = 'Voice Studio';
  voiceSelect.after(button);

  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'voca-studio-title');
  dialog.className = 'voca-studio';
  dialog.innerHTML = '<h2 id="voca-studio-title">Tiny Voca Voice Studio</h2>' +
    '<p>Choose how Tiny Voca reads. Styles adjust speaking speed and pauses on newly generated audio.</p>' +
    '<p><label>English voice <select id="voca-story-voice"><option value="">Original · use toolbar voice</option><option value="sf1">Story Female</option><option value="sm3">Story Male</option></select></label></p>' +
    '<p>Story voices share a one-time 21 MB model download on this device.</p>' +
    '<p><label>Reading style <select></select></label></p>' +
    '<div class="voca-studio-actions"><button type="button">Preview voice</button><button type="button" autofocus>Close</button></div>' +
    '<p role="status" aria-live="polite"></p>';
  document.body.append(dialog);
  const [storySelect, select] = dialog.querySelectorAll('select');
  for (const name of Object.keys(vocaStyles)) select.add(new Option(name, name));
  const [preview, close] = dialog.querySelectorAll('button');
  const status = dialog.querySelector<HTMLElement>('[role=status]')!;
  const audio = new Audio();
  let url = '';
  let version = 0;

  function stopPreview() {
    version++;
    audio.pause();
    audio.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = '';
    preview.disabled = choosingVoice;
    status.textContent = '';
  }

  button.onclick = async () => {
    select.value = getVocaStyle();
    storySelect.disabled = true;
    dialog.showModal();
    const { getStoryVoice } = await import('./voca');
    storySelect.value = getStoryVoice();
    storySelect.disabled = choosingVoice;
  };
  let choosingVoice = false;
  storySelect.onchange = async () => {
    const choice = storySelect.value as StoryVoice;
    stopPreview();
    const run = version;
    choosingVoice = true;
    storySelect.disabled = true;
    preview.disabled = true;
    try {
      const { getStoryVoice, setStoryVoice, loadStoryVoices } = await import('./voca');
      if (choice) {
        status.textContent = 'Preparing Story voices…';
        await loadStoryVoices((done, total) => {
          if (run === version) status.textContent = 'Downloading Story voices · ' + Math.round(100 * done / total) + '%';
        });
      }
      if (choice !== getStoryVoice()) stopReading();
      setStoryVoice(choice);
      onVoiceChange?.();
      if (run === version) status.textContent = 'English voice saved.';
    } catch {
      const { getStoryVoice } = await import('./voca');
      storySelect.value = getStoryVoice();
      if (run === version) status.textContent = 'Story voices could not load. Try again when online.';
    } finally {
      choosingVoice = false;
      storySelect.disabled = false;
      preview.disabled = false;
    }
  };
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    stopPreview();
    if (button.getClientRects().length) button.focus({preventScroll: true});
  });
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
    }
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const {left, right, top, bottom} = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  select.onchange = () => {
    stopPreview();
    setVocaStyle(select.value as VocaStyle);
    status.textContent = 'Style saved. It applies as new audio is generated.';
  };
  audio.onended = stopPreview;
  preview.onclick = async () => {
    if (choosingVoice) return;
    stopReading();
    const run = ++version;
    preview.disabled = true;
    status.textContent = 'Preparing preview…';
    try {
      const { vocaSynthesize } = await import('./voca');
      if (run !== version) return;
      const wav = await vocaSynthesize('The rain had stopped. Outside, the streets were quiet; a light was still on upstairs.', voice());
      if (run !== version) return;
      url = URL.createObjectURL(new Blob([new Uint8Array(wav)], {type: 'audio/wav'}));
      audio.src = url;
      await audio.play();
      if (run === version) status.textContent = 'Playing preview';
    } catch {
      if (run === version) {
        stopPreview();
        status.textContent = 'Tiny Voca could not play the preview. Check the voice files and try again.';
      }
    }
  };
}
