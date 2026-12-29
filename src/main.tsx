import { ConnectionNotice } from './components/InstallApp.tsx';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<><ConnectionNotice /><App /></>);
