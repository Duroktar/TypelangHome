import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface FfiWindow extends Window {
  confetti?: unknown;
  lodash?: unknown;
  _?: unknown;
  zod?: unknown;
  z?: unknown;
  __typelangFfiReady?: Promise<void>;
}

const ffiWindow = window as FfiWindow;

// Lazily load NPM FFI packages into a dedicated chunk and expose them globally
// for TypeLang runtime sandbox and interactive live preview without blocking boot.
ffiWindow.__typelangFfiReady = Promise.all([
  import('canvas-confetti'),
  import('lodash'),
  import('zod'),
])
  .then(([confettiMod, lodashMod, zodMod]) => {
    ffiWindow.confetti = confettiMod.default;
    ffiWindow.lodash = lodashMod.default;
    ffiWindow._ = lodashMod.default;
    ffiWindow.zod = zodMod;
    ffiWindow.z = zodMod;
  })
  .catch((err) => {
    console.warn('[TypeLang] Failed to preload optional NPM FFI globals:', err);
  });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
