import { SlashCommandBuilder } from "discord.js";
import { detectAdapter, scanServerFiles } from "../adapters/index.js";
import { RconParseError } from "../core/parsers.js";
import { RconUnavailableError } from "../core/rcon.js";
import { getServerStatus } from "../core/status.js";
import { baseEmbed, COLORS } from "../util/embeds.js";
import { safeText } from "../util/escape.js";
import { log } from "../util/log.js";
import { texts } from "../util/texts.js";
import type { Command } from "./types.js";

export const runas: Command = {
  data: new SlashCommandBuilder()
    .setName("runas")
    .setDescription("Versión, mods y datos técnicos del servidor"),

  async execute(interaction, { config, rcon, profile }) {
    // `version` solo existe desde 26.x: en 1.21.1 la versión sale del ping y no se manda el comando.
    const hasVersionCommand = (await profile.get()).id === "modern";
    const [status, version] = await Promise.all([
      getServerStatus(config.MC_HOST, config.MC_PORT, config.RCON_TIMEOUT_MS),
      (hasVersionCommand ? rcon.queryVersion() : Promise.resolve(null)).catch((error: unknown) => {
        // Un servidor no vanilla responde otra cosa a `version`: no es un error grave.
        if (!(error instanceof RconUnavailableError || error instanceof RconParseError)) throw error;
        log.warn(`/runas sin datos de RCON: ${error.message}`);
        return null;
      }),
    ]);

    if (!status.online && !version) {
      await interaction.editReply({
        embeds: [baseEmbed(COLORS.error).setTitle(texts.realmOfflineTitle).setDescription(texts.realmOfflineBody)],
      });
      return;
    }

    const f = texts.runesFields;
    const versionName = version?.name ?? (status.online ? status.version : "?");
    const files = await scanServerFiles(config.DATA_DIR);
    const input = {
      versionName: status.online ? status.version : versionName,
      dataFiles: files.dataFiles,
      neoforgeVersions: files.neoforgeVersions,
    };
    const adapter = detectAdapter(input);
    const embed = baseEmbed()
      .setTitle(texts.runesTitle)
      .addFields(
        { name: f.version, value: safeText(versionName, 64), inline: true },
        { name: f.loader, value: safeText(adapter.describe?.(input) ?? adapter.displayName, 40), inline: true },
      );
    if (adapter.id !== "vanilla") {
      embed.addFields({ name: f.mods, value: files.modJars.length > 0 ? texts.runesMods(files.modJars.length) : texts.runesNoMods, inline: true });
    }

    const protocol = version?.protocol ?? (status.online ? status.protocol : null);
    if (protocol !== null) embed.addFields({ name: f.protocol, value: String(protocol), inline: true });

    if (version) {
      if (version.dataVersion !== null) {
        embed.addFields({ name: f.dataVersion, value: String(version.dataVersion), inline: true });
      }
      if (version.resourcePack && version.dataPack) {
        embed.addFields({
          name: f.packs,
          value: `${safeText(version.resourcePack, 16)} / ${safeText(version.dataPack, 16)}`,
          inline: true,
        });
      }
      if (version.buildTime) embed.addFields({ name: f.build, value: safeText(version.buildTime, 64) });
    } else if (hasVersionCommand) {
      // En 1.21.1 no hay `version` por diseño: ahí la ausencia no es un fallo y no se avisa.
      embed.setDescription(texts.runesNoRcon);
    }

    await interaction.editReply({ embeds: [embed] });
  },
};
