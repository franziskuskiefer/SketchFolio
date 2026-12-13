import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import '@excalidraw/excalidraw/index.css';
import './index.css';
import App from './App.tsx';

registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(<App />);
