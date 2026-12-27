// Displaying the interface, once the language is loaded (main.tsx).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyPalette, storedPalette } from './lib';

export function start(): void {
  applyPalette(storedPalette());
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
