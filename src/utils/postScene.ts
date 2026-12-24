import frostWide from "@/assets/frost-wide.webp";
import irisWide from "@/assets/iris-wide.webp";
import emberWide from "@/assets/ember-wide.webp";
import tideWide from "@/assets/tide-wide.webp";
import tide from "@/assets/tide.webp";
import ember from "@/assets/ember.webp";
import iris from "@/assets/iris.webp";
import frost from "@/assets/frost.webp";

const scenes = [
  { image: tide, wide: tideWide, dark: "#76e5d6", light: "#006a60" },
  { image: iris, wide: irisWide, dark: "#d0aeff", light: "#7041b2" },
  { image: ember, wide: emberWide, dark: "#ffae85", light: "#a13b18" },
  { image: frost, wide: frostWide, dark: "#94caff", light: "#1859ae" },
];

export function postScene(id: string) {
  const slug = id.split("/").pop() ?? id;
  const number = slug.match(/^\d+/);
  const index = number
    ? Number(number[0])
    : Array.from(slug).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const { image, wide, dark, light } = scenes[index % scenes.length];
  return { image, wide, style: `--night:${dark};--day:${light}` };
}
