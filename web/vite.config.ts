import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Fonts are separate files, because the page may not load anything written into the styles.
export default defineConfig({ plugins: [react(), tailwindcss()], build: { assetsInlineLimit: 0 } });
