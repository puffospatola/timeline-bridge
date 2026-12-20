import './styles.css';
import { App } from './ui/app';

const app = new App(document.body);
// Utile per il debug dalla console del browser.
(window as unknown as { timelineBridge: App }).timelineBridge = app;
