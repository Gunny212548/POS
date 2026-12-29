import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { connect } from './hub.ts';
import './styles.css';

connect();
createRoot(document.getElementById('root')!).render(<App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    location.reload();
  });
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
    void reg.update();
  });
}
