import './styles.css';
import { App } from './ui/app';

const app = new App(document.body);
// Handy for debugging from the browser console.
(window as unknown as { timelineBridge: App }).timelineBridge = app;
