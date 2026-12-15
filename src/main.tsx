import { createRoot } from 'react-dom/client';
import '@excalidraw/excalidraw/index.css';
import './index.css';
import App from './App.tsx';
import { initPWAUpdateRegistration } from './hooks/usePWAUpdate';

initPWAUpdateRegistration();

createRoot(document.getElementById('root')!).render(<App />);
