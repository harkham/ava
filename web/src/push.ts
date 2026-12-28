// The installable app and notifications, on the browser side: service worker, installation, Web Push subscription.
import { useEffect, useState } from 'react';
import { t } from './language';

/** The event through which Chrome offers to install the app (not in the DOM types yet). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installEvent: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** When the interface starts: registers the service worker and listens to what it asks for. */
export function startPwa(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker not registered:', error));
  // A notification tapped while Ava is already open: go to the right page without reloading.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'ouvrir' && typeof event.data.hash === 'string') window.location.hash = event.data.hash;
  });
  // Chrome offers the installation through an event, which is kept for the “Install” button in Settings.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event as BeforeInstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    changed();
  });
}

/** A phone or a tablet. An iPad says it is a Mac, but a Mac has no touch screen. */
export const onPhone = () => /Android|iPhone|iPod|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** The interface runs as an installed app, not in a tab of the browser. */
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches;

/** Can the installation be offered, and is the interface already running as an app? */
export function useInstall() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((n) => n + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return {
    installed: isStandalone(),
    canInstall: installEvent !== null,
    async install() {
      if (!installEvent) return;
      await installEvent.prompt();
      await installEvent.userChoice;
      installEvent = null;
      changed();
    },
  };
}

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const toBase64Url = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * Asks for permission, then subscribes this browser with Ava's public key. A subscription made with another key (the
 * server has changed it) is replaced.
 */
export async function subscribe(publicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(t('Notifications denied: allow them for Ava in the site settings.'));
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const key = existing?.options.applicationServerKey;
  if (existing && key && toBase64Url(key) === publicKey) return existing;
  await existing?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
}

/** The same identifier as the server (src/core/push.ts): the start of the SHA-256 hash of the endpoint. */
export async function deviceIdOf(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

/** A readable name for this device, e.g. “Android, Chrome”. */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const system = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : t('browser');
  return `${system}, ${browser}`;
}
