import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './ui/fonts.css';
import { App } from './App';
import { applyBrandAccent } from './brand';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { OfflineNotice } from './ui/OfflineNotice';

const rootElement = document.querySelector('#root');

if (rootElement === null) {
  throw new Error('Root element was not found');
}

applyBrandAccent();

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary scope="app">
      <App />
      <OfflineNotice />
    </ErrorBoundary>
  </StrictMode>,
);
