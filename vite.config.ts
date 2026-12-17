import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
    // Relative paths, so the same build works on GitHub Pages (under /dui/)
    // and inside a Capacitor app.
    base: './',
    plugins: [
        svelte(),
        VitePWA({
            registerType: 'autoUpdate',
            includeAssets: ['icon.svg', 'apple-touch-icon.png'],
            manifest: {
                name: 'DataDisc',
                short_name: 'DataDisc',
                description: 'View and download DataDisc throw logs',
                theme_color: '#000000',
                background_color: '#000000',
                display: 'standalone',
                start_url: '.',
                icons: [
                    { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
                    { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
                    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
                ],
                file_handlers: [{ action: '.', accept: { 'application/octet-stream': ['.ddl'] } }],
            },
            workbox: {
                globPatterns: ['**/*.{js,css,html,svg,png,ddl}'],
            },
        }),
    ],
    test: {
        include: ['src/**/*.test.ts'],
    },
});
