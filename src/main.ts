import { mountUiIconSprite } from './content/ui-icons';
import { loadPreferences } from './storage/prefs-store';
import { initPwaInstallController } from './ui/pwa-install-controller';
import { initPwaUpdateLifecycle } from './ui/pwa-update-lifecycle';
import { StudioApp } from './ui/studio-app';
import { applyThemePreference } from './ui/theme-controller';

const bootPrefs = loadPreferences();
applyThemePreference(bootPrefs.themePreference, bootPrefs.highContrast);
document.body.classList.toggle('high-contrast', bootPrefs.highContrast);
initPwaUpdateLifecycle();
initPwaInstallController();
mountUiIconSprite();
(window as Window & { __PB_APP_BOOTED?: boolean }).__PB_APP_BOOTED = true;
new StudioApp();
