import type { ServerAdapter } from "./types.js";

/** El manifiesto que deja itzg al instalar NeoForge (también con TYPE=MODRINTH). */
const MANIFEST = ".neoforge-manifest.json";

/**
 * NeoForge se reconoce por ficheros, nunca por variables de entorno: el servidor se instala con
 * itzg `TYPE=MODRINTH`, así que no hay ninguna que diga «NeoForge». Verificado en 1.21.1: existe
 * `libraries/net/neoforged/neoforge/21.1.268/` y `.neoforge-manifest.json` en la raíz.
 */
export const neoforgeAdapter: ServerAdapter = {
  id: "neoforge",
  displayName: "NeoForge",
  detect: ({ dataFiles = [], neoforgeVersions = [] }) => neoforgeVersions.length > 0 || dataFiles.includes(MANIFEST),
  describe: ({ neoforgeVersions = [] }) => {
    const version = neoforgeVersions[0];
    return version ? `NeoForge ${version}` : "NeoForge";
  },
};
