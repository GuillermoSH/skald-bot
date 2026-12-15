import { ChannelType } from "discord.js";
import { describe, expect, it } from "vitest";
import { buildRulesEmbeds, matchGuideChannels } from "../src/rules.js";

const total = (embeds: ReturnType<typeof buildRulesEmbeds>) =>
  embeds.reduce((n, e) => {
    const j = e.toJSON();
    return n + (j.title?.length ?? 0) + (j.description?.length ?? 0) + (j.footer?.text.length ?? 0);
  }, 0);

const text = (embeds: ReturnType<typeof buildRulesEmbeds>) => embeds.map((e) => e.toJSON().description ?? "").join("\n");

describe("buildRulesEmbeds", () => {
  it("tarjeta de cabecera: título, bienvenida e imagen en el primer embed; normas en el siguiente", () => {
    const [header, rules] = buildRulesEmbeds({ version: null, address: null, jarlId: null, imageUrl: "attachment://runas.png" });
    expect(header?.toJSON().description).toMatch(/^# 📜 Las runas del reino\nBienvenido/);
    expect(header?.toJSON().image?.url).toBe("attachment://runas.png");
    expect(rules?.toJSON().description).toMatch(/^## ⚖️ Las normas/);
    expect(rules?.toJSON().image).toBeUndefined();
  });

  it("cada norma tiene su cabecera con número", () => {
    const all = text(buildRulesEmbeds({ version: null, address: null, jarlId: null }));
    expect(all).toContain("### 1️⃣ Honra a los demás guerreros\nNada de insultos");
    expect(all).toContain("### 8️⃣ La palabra del Jarl es ley");
  });

  it("cómo entrar: pasos numerados, versión, Jarl y dirección en bloque de código", () => {
    const all = text(buildRulesEmbeds({ version: "26.2", address: "reino.example:25565", jarlId: "111111111111111111" }));
    expect(all).toContain("Java 26.2");
    expect(all).toContain("1. Pídele el túnel a <@111111111111111111>.");
    expect(all).toContain("### 📍 Dirección del reino\n```\nreino.example:25565\n```");
  });

  it("sin dirección ni Jarl configurados, no deja huecos", () => {
    const all = text(buildRulesEmbeds({ version: null, address: null, jarlId: null }));
    expect(all).not.toContain("Dirección");
    expect(all).not.toContain("null");
    expect(all).toContain("Pídele el túnel al Jarl.");
  });

  it("cabe en los límites de Discord (4096 por descripción, 6000 por mensaje)", () => {
    const embeds = buildRulesEmbeds({
      version: "26.2",
      address: "x".repeat(100),
      jarlId: "111111111111111111",
      imageUrl: "attachment://runas.png",
    });
    for (const e of embeds) expect(e.toJSON().description?.length ?? 0).toBeLessThanOrEqual(4096);
    expect(total(embeds)).toBeLessThanOrEqual(6000);
  });
});

describe("guía de canales", () => {
  const guild = [
    { id: "1", name: "📯┃gjallarhorn", type: ChannelType.GuildText },
    { id: "2", name: "🔥 Hoguera del clan", type: ChannelType.GuildVoice },
    { id: "3", name: "📖┃crónicas", type: ChannelType.GuildText },
    { id: "9", name: "⚔️ VALHALLA cuervos", type: ChannelType.GuildCategory },
  ];

  it("encuentra los canales por nombre (no las categorías)", () => {
    const ids = matchGuideChannels(guild);
    expect(ids.get("gjallarhorn")).toBe("1");
    expect(ids.get("hoguera")).toBe("2");
    expect(ids.has("cuervos")).toBe(false);
  });

  it("agrupa por categoría, enlaza los encontrados y deja en texto los que no", () => {
    const all = text(buildRulesEmbeds({ version: null, address: null, jarlId: null, channelIds: matchGuideChannels(guild) }));
    expect(all).toContain("### 🏰 Asgard");
    expect(all).toContain("<#1> · llegadas");
    expect(all).toContain("<#2> · voz");
    expect(all).toContain("🐦‍⬛┃cuervos · Skald avisa");
  });

  it("dice «con mods» y el cargador si se detecta uno, y «sin mods» si no", () => {
    const withMods = text(buildRulesEmbeds({ version: "1.21.1", loader: "NeoForge 21.1.268", address: null, jarlId: null }));
    expect(withMods).toContain("con mods (NeoForge 21.1.268)");
    expect(withMods).not.toContain("sin mods");
    const vanilla = text(buildRulesEmbeds({ version: "26.2", loader: null, address: null, jarlId: null }));
    expect(vanilla).toContain("sin mods");
    expect(text(buildRulesEmbeds({ version: "26.2", address: null, jarlId: null }))).toContain("sin mods");
  });
});
