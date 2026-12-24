import { createRoot } from 'react-dom/client';
import { installDiagnostics } from './diagnostics.js';
import App from './App.jsx';
import AuthBootstrap from './components/AuthBootstrap.js';
import ErrorBoundary from './components/ErrorBoundary.js';
import { registerServiceWorker } from './sw-register.js';
import './styles.css';
import './desktopLayout.css';
import './components/toolTone.css';
import './components/gitTone.css';
import './components/browserTone.css';

declare global {
  interface Window {
    __hideBootSplash?: () => void;
  }
}

installDiagnostics();

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
// A crash anywhere below must not leave a blank page the user can only escape by restarting the app.
createRoot(root).render(
  <ErrorBoundary scope="page">
    <AuthBootstrap><App /></AuthBootstrap>
  </ErrorBoundary>,
);
registerServiceWorker();

// Fade out the inline boot splash once React has painted AND the app CSS is ready.
// asyncAppCss (vite.config.js) loads the stylesheet with media="print" so it doesn't block the
// splash's first paint. The tradeoff: if CSS hasn't arrived by the time React mounts, hiding the
// splash immediately reveals an unstyled page. We wait for the link's load event to be safe.
if (typeof window !== 'undefined' && window.__hideBootSplash) {
  const cssLinks = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .filter((link) => link.media === 'print');
  const waitCss = cssLinks.length
    ? new Promise<void>((resolve) => {
      let remaining = cssLinks.length;
      cssLinks.forEach((link) => link.addEventListener('load', () => {
        remaining -= 1;
        if (remaining === 0) resolve();
      }, { once: true }));
    })
    : Promise.resolve();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    void waitCss.then(() => window.__hideBootSplash?.());
  }));
}
