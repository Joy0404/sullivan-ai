const port = chrome.runtime.connect({name: 'typed/' + location.hash.slice(1)});
const input = document.querySelector('input');
let sent = false;
function finish(text) {
  if (sent) return;
  sent = true;
  port.postMessage({text});
}
document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  if (input.value.trim()) finish(input.value.trim());
});
document.querySelector('[type=button]').addEventListener('click', () => finish(''));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing) finish('');
});
port.onMessage.addListener(message => {
  if (message.close) window.close();
  else if (message.help) document.querySelector('#help').textContent = message.help;
});
port.onDisconnect.addListener(() => window.close());
