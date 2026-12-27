import { loadLanguage, language, expectedLanguage, rememberedLanguage, browserLanguage, type Language } from './language';
import { startPwa } from './push';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';

// The chosen theme applies from the start, sign-in screen included (not only once signed in).
try {
  const theme = localStorage.getItem('hive-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // storage unavailable: the system theme
}

// The installable app and its notifications (service worker). Right away: Chrome offers installation only once.
startPwa();

/** The one the device knows; on a new device, the server's. */
async function startLanguage(): Promise<Language> {
  const remembered = rememberedLanguage();
  if (remembered) return remembered;
  try {
    const response = await fetch('/api/auth/status');
    if (response.ok) return expectedLanguage(await response.json());
  } catch {
    // Ava is not responding: App will say so, in the browser's language.
  }
  return browserLanguage();
}

// The rest of the interface is loaded only once the language is known: its module constants contain text.
void (async () => {
  try {
    await loadLanguage(await startLanguage());
  } catch (error) {
    console.warn('Dictionary not loaded, the interface stays in English:', error);
  }
  document.documentElement.lang = language();
  (await import('./start')).start();
})();
