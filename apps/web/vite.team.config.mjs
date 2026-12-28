import { defineConfig } from "vite-plus";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import * as NodeURL from "node:url";

const path = (relative) => NodeURL.fileURLToPath(new URL(relative, import.meta.url));
const workspace = "../../deploy/bots/workspace/";
export default defineConfig({
  root: path("./"),
  publicDir: false,
  base: "/team-assets/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // Keep the owner draft store and RPC client out of member browsers.
      { find: /^(?:~|\.\.(?:\/\.\.)?)\/lib\/utils$/, replacement: path("./src/lib/classNames.ts") },
      {
        find: /^~\/(hooks\/useSettings|lib\/windowControlsOverlay)$/,
        replacement: path(workspace + "ui/preferences.mjs"),
      },
      { find: "~", replacement: path("./src") },
    ],
    dedupe: ["react", "react-dom", "lucide-react", "gt-react", "@fontsource-variable/inter"],
  },
  build: {
    outDir: path(workspace + "public/team-assets"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      preserveEntrySignatures: "strict",
      input: path(workspace + "ui/Team.jsx"),
      output: {
        entryFileNames: "team.js",
        assetFileNames: (asset) =>
          asset.names[0]?.endsWith(".css") ? "team.css" : "[name]-[hash][extname]",
        chunkFileNames: "[name]-[hash].js",
      },
    },
  },
});
