// Runs in Chrome's isolated world only in an explicitly connected lecture document.
// A port from the learner view owns the listeners. Disconnecting restores native keys.
export function installPlayerKeys() {
  if (globalThis.__sullivanPlayerKeysInstalled) return;
  globalThis.__sullivanPlayerKeysInstalled = true;
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'sullivan-player-space' || port.sender?.id !== chrome.runtime.id ||
        !port.sender.url?.startsWith(chrome.runtime.getURL('index.html'))) return;
    const connectedUrl = location.href;
    let down = false;
    const controller = new AbortController();
    const options = {capture: true, signal: controller.signal};
    function cancel() {
      down = false;
      port.postMessage('cancel');
    }
    function key(event) {
      if (location.href !== connectedUrl) {port.disconnect();controller.abort();return;}
      if (!event.isTrusted || event.code !== 'Space') return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing ||
          event.composedPath().some(el => el.isContentEditable || el.matches?.(
            'input,textarea,select,button,a[href],summary,dialog,[role="button"],[role="textbox"],[role="slider"]'))) return;
      if (event.type === 'keyup' && !down) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keydown') {
        if (!event.repeat && !down) { down = true; port.postMessage('down'); }
      } else { down = false; port.postMessage('up'); }
    }
    window.addEventListener('keydown', key, options);
    window.addEventListener('keyup', key, options);
    for (const name of ['blur','pointerdown','focusin','compositionstart']) window.addEventListener(name, cancel, options);
    port.onDisconnect.addListener(() => controller.abort());
  });
}
