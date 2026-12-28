import type { Plugin } from "vite-plus";

import { RELEASE_FILE, RELEASES } from "../src/whatsNew/releases";

/**
 * Publishes the version, its notes and the name of the page's entry script. That name changes with
 * any change to the web app, so open pages notice a deploy even when nobody raised the version.
 */
export function releaseFilePlugin(): Plugin {
  return {
    name: "botdeck:release-file",
    apply: "build",
    generateBundle(_options, bundle) {
      RELEASES.forEach(({ version }, index) => {
        const older = RELEASES[index + 1];
        if (!/^\d+\.\d\d$/.test(version) || (older && Number(version) <= Number(older.version))) {
          this.error(
            `Release ${version} must have two decimals and be higher than the one below it`,
          );
        }
      });
      const entry = Object.values(bundle).find(
        (file) => file.type === "chunk" && file.facadeModuleId?.endsWith("/index.html"),
      );
      if (!entry) this.error("Found no entry script for index.html");
      this.emitFile({
        type: "asset",
        fileName: RELEASE_FILE,
        source: JSON.stringify({ build: entry.fileName, releases: RELEASES }),
      });
    },
  };
}
