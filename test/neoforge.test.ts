/**
 * Soporte de NeoForge 1.21.1 (perfil `classic`). Las líneas del log, la estructura de carpetas y
 * las plantillas salen de la instancia real de pruebas (verificado el 2026-12-15); los nombres de
 * jugador están cambiados, sin IPs, y el `level.dat` es sintético.
 */
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { detectAdapter, scanServerFiles } from "../src/adapters/index.js";
import { jarEnglishLoader } from "../src/core/lang.js";
import { LiveStats, objectiveName, parseScores } from "../src/core/live.js";
import { LogParser, type LogEvent } from "../src/core/logwatch.js";
import { parseTimeQuery, parseTimeValue } from "../src/core/parsers.js";
import {
  CLASSIC_PROFILE, MODERN_PROFILE, detectMinecraftVersion, fixedProfile, parseMinecraftVersion, profileForVersion, ProfileSource,
} from "../src/core/profile.js";
import { buildTellraw, buildTellrawChunks, RconClient, TellrawTooLongError, type TextPart } from "../src/core/rcon.js";
import { describeClock, parseLevelDayTime, parseLevelWeather, readWeather, readWorldClock } from "../src/core/sky.js";
import { findPlayerDirs, WorldDataUnavailableError, WorldStats } from "../src/core/stats.js";
import { liveTerms } from "../src/core/tasks.js";
import { helpMessage, HELP_BASE } from "../src/ingame.js";
import { FIXTURE_DATA, fixtureTranslator } from "./helpers.js";

const tmp = () => mkdtemp(path.join(tmpdir(), "skald-neo-"));
async function put(file: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

// ------------------------------------------------------------- perfil

describe("perfil del juego", () => {
  it("1.21.1 es classic; 26.x y las intermedias, modern; sin versión, modern", () => {
    expect(profileForVersion("1.21.1")).toBe(CLASSIC_PROFILE);
    expect(profileForVersion("1.21.4")).toBe(CLASSIC_PROFILE);
    expect(profileForVersion("1.20.1")).toBe(CLASSIC_PROFILE);
    expect(profileForVersion("1.21.5")).toBe(MODERN_PROFILE);
    expect(profileForVersion("26.2")).toBe(MODERN_PROFILE);
    expect(profileForVersion("Paper 1.21.1")).toBe(CLASSIC_PROFILE);
    expect(profileForVersion(null)).toBe(MODERN_PROFILE);
    expect(profileForVersion("rara")).toBe(MODERN_PROFILE);
    expect(parseMinecraftVersion("NeoForge 1.21.1")).toEqual([1, 21, 1]);
  });

  it("detecta la versión por el manifiesto de itzg o por libraries/", async () => {
    const a = await tmp();
    await put(path.join(a, ".neoforge-manifest.json"), '{"minecraftVersion":"1.21.1","forgeVersion":"21.1.268"}');
    expect(await detectMinecraftVersion(a)).toBe("1.21.1");

    const b = await tmp();
    await mkdir(path.join(b, "libraries/net/minecraft/server/1.21.1-20240808.144430"), { recursive: true });
    expect(await detectMinecraftVersion(b)).toBe("1.21.1");

    const c = await tmp();
    await put(path.join(c, ".neoforge-manifest.json"), "no es json");
    await mkdir(path.join(c, "libraries/net/minecraft/server/1.21.1"), { recursive: true });
    expect(await detectMinecraftVersion(c)).toBe("1.21.1");

    expect(await detectMinecraftVersion(await tmp())).toBeNull();
  });

  it("ProfileSource: los ficheros mandan sobre el ping; sin pistas, modern", async () => {
    const neo = await tmp();
    await put(path.join(neo, ".neoforge-manifest.json"), '{"minecraftVersion":"1.21.1"}');
    expect((await new ProfileSource(neo, () => Promise.resolve("26.2")).get()).id).toBe("classic");

    const fabric = await tmp();
    expect((await new ProfileSource(fabric, () => Promise.resolve("26.2")).get()).id).toBe("modern");
    expect((await new ProfileSource(fabric, () => Promise.resolve("1.21.1")).get()).id).toBe("classic");
    expect((await new ProfileSource(fabric, () => Promise.reject(new Error("caído"))).get()).id).toBe("modern");
  });
});

// ------------------------------------------------------------- punto 1: rutas del mundo

const UUID = "62310d62-0b8a-4345-b8c2-187d7806a103";
const statsJson = JSON.stringify({ stats: { "minecraft:custom": { "minecraft:deaths": 3 } }, DataVersion: 3955 });
const advJson = JSON.stringify({
  "minecraft:story/mine_stone": { criteria: { has_item: "2026-12-14 21:30:54 +0000" }, done: true },
  DataVersion: 3955,
});

describe("rutas de estadísticas y logros", () => {
  it("1.21.1: <mundo>/stats y <mundo>/advancements, con el nombre del mundo de server.properties", async () => {
    const dir = await tmp();
    await put(path.join(dir, "server.properties"), "level-name=navidades\n");
    await put(path.join(dir, "navidades/stats", `${UUID}.json`), statsJson);
    await put(path.join(dir, "navidades/advancements", `${UUID}.json`), advJson);
    const [player] = await new WorldStats(dir).players();
    expect(player?.uuid).toBe(UUID);
    expect(player?.stats["minecraft:custom"]?.["minecraft:deaths"]).toBe(3);
    expect(player?.advancements.map((a) => a.id)).toEqual(["minecraft:story/mine_stone"]);
  });

  it("26.x sigue leyendo players/stats y players/advancements", async () => {
    const [player] = await new WorldStats(FIXTURE_DATA).players();
    expect(player?.stats).toBeDefined();
    const dirs = await findPlayerDirs(path.join(FIXTURE_DATA, "world"));
    expect(dirs?.statsDir.endsWith(path.join("players", "stats"))).toBe(true);
  });

  it("gana la carpeta que tenga ficheros; con empate, la de 26.x", async () => {
    const both = await tmp();
    await put(path.join(both, "w/players/stats", `${UUID}.json`), statsJson);
    await put(path.join(both, "w/stats", `${UUID}.json`), statsJson);
    expect((await findPlayerDirs(path.join(both, "w")))?.statsDir.endsWith(path.join("players", "stats"))).toBe(true);

    const emptyModern = await tmp();
    await mkdir(path.join(emptyModern, "w/players/stats"), { recursive: true });
    await put(path.join(emptyModern, "w/stats", `${UUID}.json`), statsJson);
    expect((await findPlayerDirs(path.join(emptyModern, "w")))?.statsDir).toBe(path.join(emptyModern, "w/stats"));
  });

  it("mundo recién creado (level.dat, sin stats/ aún): sin jugadores, sin error", async () => {
    const dir = await tmp();
    await put(path.join(dir, "server.properties"), "level-name=nuevo\n");
    await put(path.join(dir, "nuevo/level.dat"), "x");
    await mkdir(path.join(dir, "nuevo/playerdata"), { recursive: true });
    const world = new WorldStats(dir);
    expect(await world.players()).toEqual([]);
    // En cuanto el servidor guarda al primer jugador, aparecen sus datos.
    await put(path.join(dir, "nuevo/stats", `${UUID}.json`), statsJson);
    const later = new WorldStats(dir);
    expect((await later.players()).map((p) => p.uuid)).toEqual([UUID]);
  });

  it("sin ninguna carpeta, error claro", async () => {
    const dir = await tmp();
    await put(path.join(dir, "server.properties"), "level-name=nada\n");
    await expect(new WorldStats(dir).players()).rejects.toBeInstanceOf(WorldDataUnavailableError);
  });
});

// ------------------------------------------------------------- punto 2: tellraw clásico

describe("tellraw con el perfil classic (JSON, 1.21.1)", () => {
  const json = (cmd: string, prefix: string) => JSON.parse(cmd.slice(prefix.length)) as Record<string, unknown>[];

  it("JSON clásico con hoverEvent/clickEvent y sin los nombres de 26.x", () => {
    const parts: TextPart[] = [
      { text: "Skald", color: "gold", bold: true },
      { text: " ayuda", color: "aqua", suggest: "!ayuda", hover: "Pulsa\nsegunda línea" },
      { text: " enlace", url: "https://discord.com/x", hover: "https://discord.com/x" },
    ];
    const cmd = buildTellraw("Ragnar", parts, undefined, CLASSIC_PROFILE);
    const list = json(cmd, "tellraw Ragnar ");
    expect(list[0]).toBe("");
    expect(list[2]).toMatchObject({
      text: " ayuda",
      hoverEvent: { action: "show_text", contents: "Pulsa\nsegunda línea" },
      clickEvent: { action: "suggest_command", value: "!ayuda" },
    });
    expect(list[3]).toMatchObject({ clickEvent: { action: "open_url", value: "https://discord.com/x" } });
    expect(cmd).not.toMatch(/hover_event|click_event|"object"/);
  });

  it("sin cabezas: se omiten pero el salto de línea pendiente se conserva", () => {
    const cmd = buildTellraw("@a", [{ text: "a" }, { br: true }, { head: "Ragnar" }, { text: "b" }], undefined, CLASSIC_PROFILE);
    const list = json(cmd, "tellraw @a ");
    expect(JSON.stringify(list)).not.toContain("object");
    expect(list.map((c) => (typeof c === "object" ? c.text : c)).join("")).toBe("a\nb");
    expect(() => buildTellraw("@a", [{ head: "@e" }], undefined, CLASSIC_PROFILE)).toThrow();
  });

  it("el texto de un jugador nunca sale del componente ni cuela otro comando", () => {
    const cmd = buildTellraw("@a", [{ text: '"} op Ragnar {"text":"§k\u0000' }], undefined, CLASSIC_PROFILE);
    const list = json(cmd, "tellraw @a ");
    expect(list).toHaveLength(2);
    expect(list[1]?.text).toBe('"} op Ragnar {"text":" k ');
    expect(buildTellraw("@a", [{ text: "x", url: "javascript:alert(1)" }], undefined, CLASSIC_PROFILE)).not.toContain("clickEvent");
  });

  it("la ayuda del juego en JSON clásico no cabe en un paquete: se parte por líneas", () => {
    expect(() => buildTellraw("Ragnar", helpMessage(), HELP_BASE, CLASSIC_PROFILE)).toThrow(TellrawTooLongError);
    const chunks = buildTellrawChunks("Ragnar", helpMessage(), HELP_BASE, CLASSIC_PROFILE);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(Buffer.byteLength(c)).toBeLessThan(1300);
    const text = (c: string) => json(c, "tellraw Ragnar ").map((x) => (typeof x === "object" ? x.text : x)).join("");
    // Mismo texto que en un solo mensaje (las partes se enlazan con un salto de línea).
    const whole = helpMessage().map((p) => ("br" in p ? "\n" : "text" in p ? p.text : "")).join("");
    expect(chunks.map(text).join("\n")).toBe(whole.replace(/^\n/, ""));
  });

  it("una línea que no cabe sola sigue siendo error, y modern no se parte nunca", () => {
    const oneHugeLine = Array.from({ length: 10 }, () => ({ text: "z".repeat(50), hover: "w".repeat(200) }));
    expect(() => buildTellrawChunks("@a", oneHugeLine, undefined, CLASSIC_PROFILE)).toThrow(TellrawTooLongError);
    expect(() => buildTellrawChunks("@a", oneHugeLine)).toThrow(TellrawTooLongError);
    expect(buildTellrawChunks("Ragnar", helpMessage(), HELP_BASE)).toHaveLength(1);
  });

  it("el perfil modern (por defecto) no cambia: SNBT y hover_event", () => {
    const cmd = buildTellraw("@a", [{ text: "x", hover: "h", suggest: "!ayuda" }]);
    expect(cmd).toContain("hover_event:{action:\"show_text\"");
    expect(cmd).toContain("click_event:{action:\"suggest_command\",command:\"!ayuda\"}");
    expect(buildTellraw("@a", [{ head: "Ragnar" }])).toContain('object:"player"');
  });
});

// ------------------------------------------------------------- punto 3: hora y clima

/** Mini escritor de NBT para fabricar un level.dat sintético. */
function nbtString(s: string): Buffer {
  const b = Buffer.from(s, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}
const tag = (type: number, name: string, payload: Buffer) => Buffer.concat([Buffer.from([type]), nbtString(name), payload]);
const byteTag = (name: string, v: number) => tag(1, name, Buffer.from([v]));
const intTag = (name: string, v: number) => tag(3, name, (() => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; })());
const longTag = (name: string, v: number) => tag(4, name, (() => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return b; })());
const compound = (name: string, children: Buffer[]) => tag(10, name, Buffer.concat([...children, Buffer.from([0])]));
function levelDat(): Buffer {
  const data = compound("Data", [
    byteTag("raining", 1), byteTag("thundering", 0), intTag("rainTime", 6000), intTag("thunderTime", 92_451), intTag("clearWeatherTime", 0),
    longTag("DayTime", 296_940), longTag("Time", 216_000),
  ]);
  return gzipSync(compound("", [data]));
}

describe("hora y clima en 1.21.1", () => {
  it("los dos formatos de la respuesta de `time query`", () => {
    expect(parseTimeQuery("Clock minecraft:overworld is at 4017 tick(s)")).toBe(4017);
    expect(parseTimeValue("The time is 6000")).toBe(6000);
    expect(() => parseTimeValue("Unknown or incomplete command")).toThrow();
  });

  it("level.dat: clima y DayTime (no Time, que no cuenta el dormir)", () => {
    const raw = levelDat();
    expect(parseLevelWeather(raw)).toEqual({ raining: true, thundering: false, rainTicks: 6000, thunderTicks: 92_451, clearTicks: 0 });
    expect(parseLevelDayTime(raw)).toBe(296_940);
    expect(describeClock(296_940)).toMatchObject({ day: 13, hour: 14, minute: 56, moonPhase: 4 });
  });

  it("readWeather/readWorldClock leen level.dat con el perfil classic y no tocan nada más", async () => {
    const dir = await tmp();
    await put(path.join(dir, "server.properties"), "level-name=navidades\n");
    await put(path.join(dir, "navidades/level.dat"), levelDat());
    expect(await readWeather(dir, CLASSIC_PROFILE)).toMatchObject({ raining: true });
    expect(await readWorldClock(dir, CLASSIC_PROFILE)).toBe(296_940);
    // Con el perfil modern (26.x) no hay weather.dat ni world_clocks.dat: null, sin lanzar.
    expect(await readWeather(dir)).toBeNull();
    expect(await readWorldClock(dir)).toBeNull();
    // Y el de 26.2 sigue funcionando con sus ficheros.
    expect(await readWorldClock(FIXTURE_DATA)).toBeGreaterThan(0);
  });

  it("RCON en 1.21.1: día × 24000 + posición en el día, con comandos de la lista cerrada", async () => {
    const sent: string[][] = [];
    const exec = vi.fn((commands: readonly string[]) => {
      sent.push([...commands]);
      return Promise.resolve(["The time is 12", "The time is 6000"]);
    });
    const client = new RconClient({ host: "x", port: 1, password: "x", timeoutMs: 1, profile: fixedProfile(CLASSIC_PROFILE) });
    (client as unknown as { exec: typeof exec }).exec = exec;
    expect(await client.queryTime()).toBe(12 * 24_000 + 6000);
    expect(sent).toEqual([["time query day", "time query daytime"]]);

    const modern = new RconClient({ host: "x", port: 1, password: "x", timeoutMs: 1 });
    (modern as unknown as { exec: typeof exec }).exec = vi.fn(() => Promise.resolve(["Clock minecraft:overworld is at 4017 tick(s)"]));
    expect(await modern.queryTime()).toBe(4017);
  });
});

// ------------------------------------------------------------- punto 5: textos del jar

describe("en_us.json de NeoForge", () => {
  it("lo encuentra en libraries/net/minecraft/server/<v>-<compilación>/…-extra.jar", async () => {
    const dir = await tmp();
    const target = path.join(dir, "libraries/net/minecraft/server/1.21.1-20240808.144430/server-1.21.1-20240808.144430-extra.jar");
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(FIXTURE_DATA, "versions/26.2/server-26.2.jar"), target);
    // El lanzador sin textos (como el real) no debe confundirlo.
    await put(path.join(dir, "libraries/net/minecraft/server/1.21.1/server-1.21.1.jar"), "no es un zip");
    const table = await jarEnglishLoader(dir)("1.21.1");
    expect(table.get("death.attack.explosion.player")).toBe("%1$s was blown up by %2$s");
  });

  it("sigue encontrando el de vanilla/Fabric en versions/ y falla claro si no hay ninguno", async () => {
    expect((await jarEnglishLoader(FIXTURE_DATA)("26.2")).get("death.attack.mob")).toBeDefined();
    await expect(jarEnglishLoader(await tmp())("1.21.1")).rejects.toThrow(/en_us\.json/);
  });
});

// ------------------------------------------------------------- punto 6: log

const L = (logger: string, msg: string, time = "21:51:30.555") =>
  `[14Dec2026 ${time}] [Server thread/INFO] [${logger}/]: ${msg}`;
const MC = "net.minecraft.server.MinecraftServer";

describe("LogParser con el formato de NeoForge", () => {
  const NOW = new Date("2026-12-15T01:00:00");
  const strip = (e: LogEvent | null) => (e ? { ...e, at: undefined } : null);

  it("entradas, salidas, logros, retos, muertes y arranque (líneas reales)", async () => {
    const parser = new LogParser(await fixtureTranslator());
    expect(strip(parser.parse(L(MC, "Ragnar joined the game", "21:12:13.939"), NOW))).toMatchObject({ type: "join", player: "Ragnar" });
    expect(strip(parser.parse(L(MC, "Ragnar has made the advancement ['X' Marks the Spot]"), NOW))).toMatchObject({
      type: "advancement", kind: "task", player: "Ragnar",
    });
    expect(strip(parser.parse(L(MC, "Ragnar has completed the challenge [Emergency Escape Hatch!]"), NOW))).toMatchObject({
      type: "advancement", kind: "challenge",
    });
    expect(strip(parser.parse(L(MC, "Ragnar was blown up by Creeper"), NOW))).toMatchObject({
      type: "death", player: "Ragnar", combat: true, english: "Ragnar was blown up by Creeper",
    });
    expect(strip(parser.parse(L(MC, "Ragnar left the game", "21:53:12.626"), NOW))).toMatchObject({ type: "leave", player: "Ragnar" });
    expect(
      strip(parser.parse(L("net.minecraft.server.dedicated.DedicatedServer", 'Done (21.237s)! For help, type "help"', "21:09:49.159"), NOW)),
    ).toMatchObject({ type: "server_start" });
  });

  it("la parada del servidor (línea real de NeoForge) y la de un mod que se le parece", async () => {
    const parser = new LogParser(await fixtureTranslator());
    parser.parse(L(MC, "Ragnar joined the game"), NOW);
    expect(parser.parse(L(MC, "Stopping server", "01:14:50.595"), NOW)).toMatchObject({ type: "server_stop" });
    expect(parser.online.size).toBe(0);
    const mod = "🗣 [Easy NPC: Core] Unregister Server is stopping, saving all dirty NPCs...";
    expect(parser.parse(L("Easy NPC: Core", mod), NOW)).toBeNull();
    expect(parser.parse(L(MC, "Saving players"), NOW)).toBeNull();
  });

  it("la fecha sale de la propia línea (no depende de «ahora»)", async () => {
    const parser = new LogParser(await fixtureTranslator());
    const e = parser.parse(L(MC, "Ragnar left the game", "21:53:12.626"), new Date("2030-01-01T00:00:00"));
    expect(e?.at).toEqual(new Date(2026, 11, 14, 21, 53, 12));
  });

  it("ignora lo que no viene del servidor: aldeanos con nombre, desconexiones, mods, comandos", async () => {
    const parser = new LogParser(await fixtureTranslator());
    parser.parse(L(MC, "Ragnar joined the game"), NOW);
    const villager =
      "Villager Villager['Nitwit'/858, l='ServerLevel[navidades]', x=-274.52, y=164.00, z=118.39] died, message: 'Nitwit froze to death'";
    expect(parser.parse(L("net.minecraft.world.entity.npc.Villager", villager), NOW)).toBeNull();
    expect(parser.parse(L("net.minecraft.server.network.ServerGamePacketListenerImpl", "Ragnar lost connection: Disconnected"), NOW)).toBeNull();
    expect(parser.parse(L(MC, "[Chunky] Task running for minecraft:overworld. Processed: 289 chunks (6.84%)"), NOW)).toBeNull();
    // Lo que ejecuta Skald/itzg por RCON (gamerules, marcadores) no es un suceso del juego.
    expect(parser.parse(L(MC, "[Rcon: Gamerule playersSleepingPercentage is now set to: 50]"), NOW)).toBeNull();
    expect(parser.parse(L(MC, "[Rcon: Created new objective [sk.m.stone]]"), NOW)).toBeNull();
    expect(parser.parse(L("net.minecraft.server.rcon.thread.RconClient", "Thread RCON Client /IP shutting down"), NOW)).toBeNull();
    // Un mod que escribe «Ragnar has made the advancement…» con su propio logger no engaña.
    expect(parser.parse(L("com.mod.Spoof", "Ragnar has made the advancement [Falso]"), NOW)).toBeNull();
    expect(parser.parse(L("com.mod.Spoof", "<Ragnar> !tesoro"), NOW)).toBeNull();
    // Una línea con IP, nunca.
    expect(parser.parse(L("net.minecraft.server.players.PlayerList", "Ragnar[/10.0.0.1:5555] logged in with entity id 2 at (-3.5, 185.0, 1.5)"), NOW)).toBeNull();
  });

  it("chat desde MinecraftServer, con o sin [Not Secure]", async () => {
    const parser = new LogParser(await fixtureTranslator());
    expect(parser.parse(L(MC, "<Ragnar> !ayuda"), NOW)).toMatchObject({ type: "chat", player: "Ragnar", message: "!ayuda" });
    expect(parser.parse(L(MC, "[Not Secure] <Ragnar> hola"), NOW)).toMatchObject({ type: "chat", message: "hola" });
  });

  it("muertes que las plantillas no conocen (mods): texto en crudo, sin fallar", async () => {
    const parser = new LogParser(await fixtureTranslator());
    parser.parse(L(MC, "Ragnar joined the game"), NOW);
    const e = parser.parse(L(MC, "Ragnar was vaporized by the Mekanism Laser"), NOW);
    expect(e).toMatchObject({ type: "death", player: "Ragnar", spanish: null, english: "Ragnar was vaporized by the Mekanism Laser", cause: null });
    // Alguien que no está conectado según el log: nada.
    expect(parser.parse(L(MC, "Otro was vaporized by the Mekanism Laser"), NOW)).toBeNull();
  });

  it("el formato antiguo (26.2, sin logger) sigue igual: lo desconocido no se toma por muerte", async () => {
    const parser = new LogParser(await fixtureTranslator());
    parser.parse("[21:12:13] [Server thread/INFO]: Ragnar joined the game", NOW);
    expect(parser.parse("[21:51:30] [Server thread/INFO]: Ragnar was vaporized by the Mekanism Laser", NOW)).toBeNull();
    expect(parser.parse("[21:51:30] [Server thread/INFO]: Ragnar was blown up by Creeper", NOW)).toMatchObject({ type: "death" });
  });
});

// ------------------------------------------------------------- punto 7: adaptador

describe("adaptador NeoForge", () => {
  it("se detecta por ficheros (libraries/net/neoforged y .neoforge-manifest.json), no por entorno", async () => {
    const dir = await tmp();
    await mkdir(path.join(dir, "libraries/net/neoforged/neoforge/21.1.268"), { recursive: true });
    await mkdir(path.join(dir, "mods"), { recursive: true });
    await writeFile(path.join(dir, "mods/a.jar"), "");
    await writeFile(path.join(dir, "mods/b.jar"), "");
    await writeFile(path.join(dir, "mods/LEEME.txt"), "");
    const files = await scanServerFiles(dir);
    const input = { versionName: "1.21.1", ...files };
    const adapter = detectAdapter(input);
    expect(adapter.id).toBe("neoforge");
    expect(adapter.describe?.(input)).toBe("NeoForge 21.1.268");
    expect(files.modJars).toHaveLength(2);

    expect(detectAdapter({ versionName: "1.21.1", dataFiles: [".neoforge-manifest.json"] }).describe?.({ versionName: "1.21.1" })).toBe("NeoForge");
  });

  it("Fabric y vanilla no cambian", () => {
    const fabric = { versionName: "26.2", dataFiles: ["fabric-server-mc.26.2-loader.0.20.1-launcher.1.1.2.jar"] };
    expect(detectAdapter(fabric).id).toBe("fabric");
    expect(detectAdapter({ versionName: "26.2", dataFiles: ["server.properties"] }).id).toBe("vanilla");
  });
});

// ------------------------------------------------------------- punto 4 y 8: marcadores

describe("marcadores sk.* en 1.21.1", () => {
  it("el servidor real no creó sk.m.pale_oak_log (no existe) y Skald no lo necesita", () => {
    const missing = "sk.m.pale_oak_log";
    const names = new Set(liveTerms().map(objectiveName));
    expect(names.has(missing)).toBe(true); // sigue en el listado de 26.2…
    // …pero sin ese marcador en el servidor todo funciona: lo ausente cuenta como 0.
    const scores = parseScores("Ragnar has 2 score(s):[sk.m.oak_log]: 7[sk.c.mob_kills]: 12");
    const live = new LiveStats();
    const saved = new Date("2026-12-14T21:00:00Z");
    live.update("u", saved, new Map([["sk.m.oak_log", 0]]));
    live.update("u", saved, scores);
    const logs = [{ category: "mined" as const, key: "oak_log" }, { category: "mined" as const, key: "pale_oak_log" }];
    expect(live.extra("u", saved, logs)).toBe(7);
  });

  it("`scoreboard players list` de 1.21.1 usa las mismas plantillas que 26.2", () => {
    // en_us.json de 1.21.1: «%s has %s score(s):» y «%s: %s»; el marcador va entre corchetes.
    expect([...parseScores("Ragnar has 2 score(s):[sk.k.zombie]: 7[sk.c.mob_kills]: 12")]).toEqual([
      ["sk.k.zombie", 7], ["sk.c.mob_kills", 12],
    ]);
    expect(parseScores("Ragnar has no scores to show").size).toBe(0);
  });
});
