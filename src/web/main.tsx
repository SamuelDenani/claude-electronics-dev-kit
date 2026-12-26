import '@fontsource-variable/instrument-sans/wght.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { LocalClient } from './client/local.js';
import { RemoteClient } from './client/remote.js';
import type { KitClient } from './client/client.js';
import { App } from './ui/app.js';

const isDemo = import.meta.env.MODE === 'demo' || new URLSearchParams(location.search).has('demo');
const client: KitClient = isDemo
  ? await LocalClient.open()
  : new RemoteClient(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`);

createRoot(document.getElementById('root')!).render(<App client={client} />);
