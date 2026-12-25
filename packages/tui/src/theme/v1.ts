import { readFileSync } from "node:fs"
import type { ThemeV1Json } from "@opencode/theme/tui/v1"
import aura from "./assets/aura.json" with { type: "file" }
import ayu from "./assets/ayu.json" with { type: "file" }
import carbonfox from "./assets/carbonfox.json" with { type: "file" }
import catppuccinFrappe from "./assets/catppuccin-frappe.json" with { type: "file" }
import catppuccinMacchiato from "./assets/catppuccin-macchiato.json" with { type: "file" }
import catppuccin from "./assets/catppuccin.json" with { type: "file" }
import cobalt2 from "./assets/cobalt2.json" with { type: "file" }
import cursor from "./assets/cursor.json" with { type: "file" }
import dracula from "./assets/dracula.json" with { type: "file" }
import everforest from "./assets/everforest.json" with { type: "file" }
import flexoki from "./assets/flexoki.json" with { type: "file" }
import github from "./assets/github.json" with { type: "file" }
import gruvbox from "./assets/gruvbox.json" with { type: "file" }
import kanagawa from "./assets/kanagawa.json" with { type: "file" }
import lucentOrng from "./assets/lucent-orng.json" with { type: "file" }
import material from "./assets/material.json" with { type: "file" }
import matrix from "./assets/matrix.json" with { type: "file" }
import mercury from "./assets/mercury.json" with { type: "file" }
import monokai from "./assets/monokai.json" with { type: "file" }
import nightowl from "./assets/nightowl.json" with { type: "file" }
import nord from "./assets/nord.json" with { type: "file" }
import onedark from "./assets/one-dark.json" with { type: "file" }
import orng from "./assets/orng.json" with { type: "file" }
import osakaJade from "./assets/osaka-jade.json" with { type: "file" }
import palenight from "./assets/palenight.json" with { type: "file" }
import rosepine from "./assets/rosepine.json" with { type: "file" }
import solarized from "./assets/solarized.json" with { type: "file" }
import synthwave84 from "./assets/synthwave84.json" with { type: "file" }
import tokyonight from "./assets/tokyonight.json" with { type: "file" }
import vercel from "./assets/vercel.json" with { type: "file" }
import vesper from "./assets/vesper.json" with { type: "file" }
import zenburn from "./assets/zenburn.json" with { type: "file" }

export type { ColorValue, Theme, ThemeColor, ThemeV1Json } from "@opencode/theme/tui/v1"

function lazyTheme(path: unknown) {
  let value: ThemeV1Json | undefined
  return () => (value ??= JSON.parse(readFileSync(path as string, "utf8")) as ThemeV1Json)
}

const auraTheme = lazyTheme(aura)
const ayuTheme = lazyTheme(ayu)
const carbonfoxTheme = lazyTheme(carbonfox)
const catppuccinFrappeTheme = lazyTheme(catppuccinFrappe)
const catppuccinMacchiatoTheme = lazyTheme(catppuccinMacchiato)
const catppuccinTheme = lazyTheme(catppuccin)
const cobalt2Theme = lazyTheme(cobalt2)
const cursorTheme = lazyTheme(cursor)
const draculaTheme = lazyTheme(dracula)
const everforestTheme = lazyTheme(everforest)
const flexokiTheme = lazyTheme(flexoki)
const githubTheme = lazyTheme(github)
const gruvboxTheme = lazyTheme(gruvbox)
const kanagawaTheme = lazyTheme(kanagawa)
const lucentOrngTheme = lazyTheme(lucentOrng)
const materialTheme = lazyTheme(material)
const matrixTheme = lazyTheme(matrix)
const mercuryTheme = lazyTheme(mercury)
const monokaiTheme = lazyTheme(monokai)
const nightowlTheme = lazyTheme(nightowl)
const nordTheme = lazyTheme(nord)
const onedarkTheme = lazyTheme(onedark)
const orngTheme = lazyTheme(orng)
const osakaJadeTheme = lazyTheme(osakaJade)
const palenightTheme = lazyTheme(palenight)
const rosepineTheme = lazyTheme(rosepine)
const solarizedTheme = lazyTheme(solarized)
const synthwave84Theme = lazyTheme(synthwave84)
const tokyonightTheme = lazyTheme(tokyonight)
const vercelTheme = lazyTheme(vercel)
const vesperTheme = lazyTheme(vesper)
const zenburnTheme = lazyTheme(zenburn)

export const DEFAULT_THEMES: Record<string, ThemeV1Json> = {
  get aura() {
    return auraTheme()
  },
  get ayu() {
    return ayuTheme()
  },
  get catppuccin() {
    return catppuccinTheme()
  },
  get ["catppuccin-frappe"]() {
    return catppuccinFrappeTheme()
  },
  get ["catppuccin-macchiato"]() {
    return catppuccinMacchiatoTheme()
  },
  get cobalt2() {
    return cobalt2Theme()
  },
  get cursor() {
    return cursorTheme()
  },
  get dracula() {
    return draculaTheme()
  },
  get everforest() {
    return everforestTheme()
  },
  get flexoki() {
    return flexokiTheme()
  },
  get github() {
    return githubTheme()
  },
  get gruvbox() {
    return gruvboxTheme()
  },
  get kanagawa() {
    return kanagawaTheme()
  },
  get material() {
    return materialTheme()
  },
  get matrix() {
    return matrixTheme()
  },
  get mercury() {
    return mercuryTheme()
  },
  get monokai() {
    return monokaiTheme()
  },
  get nightowl() {
    return nightowlTheme()
  },
  get nord() {
    return nordTheme()
  },
  get ["one-dark"]() {
    return onedarkTheme()
  },
  get ["osaka-jade"]() {
    return osakaJadeTheme()
  },
  get orng() {
    return orngTheme()
  },
  get ["lucent-orng"]() {
    return lucentOrngTheme()
  },
  get palenight() {
    return palenightTheme()
  },
  get rosepine() {
    return rosepineTheme()
  },
  get solarized() {
    return solarizedTheme()
  },
  get synthwave84() {
    return synthwave84Theme()
  },
  get tokyonight() {
    return tokyonightTheme()
  },
  get vesper() {
    return vesperTheme()
  },
  get vercel() {
    return vercelTheme()
  },
  get zenburn() {
    return zenburnTheme()
  },
  get carbonfox() {
    return carbonfoxTheme()
  },
}
