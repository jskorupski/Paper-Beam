import { mountUiIconSprite } from './content/ui-icons';
import { StudioApp } from './ui/studio-app';

if ('serviceWorker' in navigator && window.location.port !== '8443') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}

mountUiIconSprite();
new StudioApp();
