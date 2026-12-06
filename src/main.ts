import { mountUiIconSprite } from './content/ui-icons';
import { loadPreferences } from './storage/prefs-store';
import { initPwaUpdateLifecycle } from './ui/pwa-update-lifecycle';
import { StudioApp } from './ui/studio-app';
import { applyThemePreference } from './ui/theme-controller';

applyThemePreference(loadPreferences().themePreference);
initPwaUpdateLifecycle();
mountUiIconSprite();
new StudioApp();
