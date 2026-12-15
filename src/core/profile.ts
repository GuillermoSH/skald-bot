/**
 * Perfil del juego: lo que cambia según la versión de Minecraft.
 *
 * - `modern` (26.x, verificado en 26.2): `tellraw` con SNBT y `hover_event`/`click_event`, cabezas
 *   de jugador, hora con `time query time`, clima y reloj en `data/minecraft/*.dat`.
 * - `classic` (hasta 1.21.4, verificado en NeoForge 1.21.1): `tellraw` con JSON y
 *   `hoverEvent`/`clickEvent`, sin cabezas, hora con `time query day` + `daytime`, clima y reloj
 *   en `level.dat`.
 *
 * Las versiones intermedias (1.21.5 – 1.21.11) se tratan como `modern`: sin verificar.
 * Se detecta por ficheros (nunca por variables de entorno) y, si no hay pistas, por la versión
 * que da el ping. Sin ninguna pista se usa `modern` (el comportamiento de siempre).
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { log } from "../util/log.js";

export interface GameProfile {
  id: "modern" | "classic";
  /** Formato de los componentes de `tellraw`: SNBT (1.21.5+) o JSON clásico. */
  text: "snbt" | "json";
  /** Cómo se lee la hora y dónde se guardan el clima y el reloj del mundo. */
  clock: "world-clock" | "level-dat";
  /** `{"object":"player"}` (cabeza de jugador en el chat): solo 1.21.9+. */
  heads: boolean;
}

export const MODERN_PROFILE: GameProfile = { id: "modern", text: "snbt", clock: "world-clock", heads: true };
export const CLASSIC_PROFILE: GameProfile = { id: "classic", text: "json", clock: "level-dat", heads: false };

/** "1.21.1" → [1, 21, 1]; null si no parece una versión. */
export function parseMinecraftVersion(raw: string): number[] | null {
  const m = /\d+(?:\.\d+)+/.exec(raw);
  return m ? m[0].split(".").map(Number) : null;
}

/** Perfil para una versión; sin versión (o ilegible), `modern`. */
export function profileForVersion(version: string | null): GameProfile {
  const parts = version ? parseMinecraftVersion(version) : null;
  if (!parts) return MODERN_PROFILE;
  const [major = 0, minor = 0, patch = 0] = parts;
  const classic = major === 1 && (minor < 21 || (minor === 21 && patch < 5));
  return classic ? CLASSIC_PROFILE : MODERN_PROFILE;
}

const VERSION_DIR_RE = /^(\d+(?:\.\d+)+)(?:-|$)/;

/**
 * Versión de Minecraft según los ficheros del servidor (solo lectura): el manifiesto que deja
 * itzg (`.neoforge-manifest.json`) o las carpetas de `libraries/net/minecraft/server/<versión>-…`.
 */
export async function detectMinecraftVersion(dataDir: string): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(path.join(dataDir, ".neoforge-manifest.json"), "utf8")) as { minecraftVersion?: unknown };
    if (typeof manifest.minecraftVersion === "string" && parseMinecraftVersion(manifest.minecraftVersion)) {
      return manifest.minecraftVersion;
    }
  } catch {
    // Sin manifiesto: se mira la carpeta de librerías.
  }
  const dirs = await readdir(path.join(dataDir, "libraries", "net", "minecraft", "server")).catch(() => [] as string[]);
  return dirs.map((d) => VERSION_DIR_RE.exec(d)?.[1]).find((v): v is string => v !== undefined) ?? null;
}

/** Quien da el perfil a los demás (RCON, clima…). */
export interface ProfileProvider {
  get(): Promise<GameProfile>;
}

/** Perfil fijo (pruebas y valor por defecto). */
export function fixedProfile(profile: GameProfile = MODERN_PROFILE): ProfileProvider {
  return { get: () => Promise.resolve(profile) };
}

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;

/** Detecta el perfil y lo revisa de vez en cuando (el servidor puede cambiar de versión). */
export class ProfileSource implements ProfileProvider {
  private current: GameProfile | null = null;
  private checkedAt = 0;
  private inflight: Promise<GameProfile> | null = null;

  constructor(
    private readonly dataDir: string,
    /** Versión según el ping, si los ficheros no dicen nada. */
    private readonly pingVersion: () => Promise<string | null> = () => Promise.resolve(null),
  ) {}

  get(): Promise<GameProfile> {
    const wait = this.current ? REFRESH_MS : RETRY_MS;
    if (this.current && Date.now() - this.checkedAt < wait) return Promise.resolve(this.current);
    this.inflight ??= this.detect().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async detect(): Promise<GameProfile> {
    let version = await detectMinecraftVersion(this.dataDir).catch(() => null);
    let source = "ficheros";
    if (!version) {
      version = await this.pingVersion().catch(() => null);
      source = "ping";
    }
    if (!version && this.current && Date.now() - this.checkedAt < RETRY_MS * 10) {
      // Sin pistas ahora mismo (servidor apagado): se mantiene lo último que se supo.
      return this.current;
    }
    const profile = profileForVersion(version);
    if (profile.id !== this.current?.id) {
      log.info(`Perfil del juego: ${profile.id} (${version ? `Minecraft ${version}, por ${source}` : "versión desconocida"})`);
    }
    this.current = profile;
    this.checkedAt = Date.now();
    return profile;
  }
}
