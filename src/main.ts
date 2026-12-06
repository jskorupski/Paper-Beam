import { mountUiIconSprite } from './content/ui-icons';
import { initPwaUpdateLifecycle } from './ui/pwa-update-lifecycle';
import { StudioApp } from './ui/studio-app';

initPwaUpdateLifecycle();
mountUiIconSprite();
new StudioApp();
