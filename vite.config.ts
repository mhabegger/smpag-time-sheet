import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // Keep SSR chunks two levels below the repo, like src/server. The store,
  // project cache and environment resolve their paths relative to the module.
  environments: {
    ssr: { build: { rollupOptions: { output: { chunkFileNames: "[name]-[hash].js" } } } },
  },
  server: {
    port: 3344,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [tailwindcss(), tanstackStart(), viteReact()],
});
