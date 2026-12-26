const el = id => document.getElementById(id);
const ask = message => chrome.runtime.sendMessage(message);
let action = null;

function show(head, text = '', label = '', run = null) {
  el('head').textContent = head;
  el('text').textContent = text;
  el('go').hidden = !label;
  el('go').disabled = false;
  el('go').textContent = label;
  action = run;
}
async function footer() {
  const { email } = await ask({ do: 'account' });
  el('foot').hidden = !email;
  el('email').textContent = email || '';
  return email;
}
const askToConnect = text => show('Connect to Read', text || 'This button needs your Read account once. It copies the sign-in from the Read website in this browser.', 'Connect', connect);

async function connect() {
  show('Connecting…');
  const { error } = await ask({ do: 'connect' });
  if (error) return askToConnect(error);
  await send();
}
async function send() {
  show('Sending…', 'You can close this and keep reading.');
  await footer();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { done, error, connect: sign } = await ask({ do: 'send', tabId: tab.id });
  await footer();
  if (sign) askToConnect(error);
  else if (error) show('Not sent', error, 'Try again', send);
  else show(done.again ? 'Queued again' : 'Sent to KOReader',
    `“${done.title}” is in your Kindle’s article inbox.${done.again ? ' It was already in Read. If the Kindle has it too, delete it there and download it again to get its pictures.' : ''}`
    + (done.missing ? ` ${done.missing} ${done.missing === 1 ? 'picture' : 'pictures'} could not be saved.` : ''));
}

el('go').addEventListener('click', () => { el('go').disabled = true; void action?.(); });
el('off').addEventListener('click', async () => { await ask({ do: 'disconnect' }); await footer(); askToConnect(); });
footer().then(email => email ? send() : askToConnect());
