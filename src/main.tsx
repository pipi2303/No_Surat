import { ActivateAdmin } from './components/ActivateAdmin.tsx';
import { ConnectionNotice } from './components/InstallApp.tsx';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const invitation = /^#activate\/([a-z0-9-]{1,48})\/([a-f0-9]{64})$/.exec(location.hash);
if (invitation) history.replaceState(null, '', location.pathname);
createRoot(document.getElementById('root')!).render(
  <>
    <ConnectionNotice />
    {invitation ? <ActivateAdmin slug={invitation[1]} token={invitation[2]} /> : <App />}
  </>,
);
