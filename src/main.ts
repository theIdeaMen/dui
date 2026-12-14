import { mount } from 'svelte';

import App from './App.svelte';
import './app.css';

// Development only: `npm run dev`, then open /?mock to try the Bluetooth and
// USB flows against pretend devices. Options go in the value as JSON, e.g.
// /?mock={"afterReset":"refuse"} (see MockOptions in browser-mocks.ts).
// import.meta.env.DEV is false in builds, so none of this ships.
if (import.meta.env.DEV) {
    const mock = new URLSearchParams(location.search).get('mock');
    if (mock !== null) {
        for (const api of ['bluetooth', 'usb']) {
            Object.defineProperty(navigator, api, { value: {}, configurable: true });
        }
        const { install } = await import('./lib/testing/browser-mocks');
        await install(mock ? JSON.parse(mock) : {});
        console.info('DUI: using pretend Bluetooth and USB devices');
    }
}

export default mount(App, { target: document.getElementById('app')! });
