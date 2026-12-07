(() => {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    window.__PB_DEFERRED_INSTALL_PROMPT = event;
  });
})();
