import tide from "@/assets/tide.webp";
import ember from "@/assets/ember.webp";
import iris from "@/assets/iris.webp";
import frost from "@/assets/frost.webp";

const scenes = [
  { image: tide, dark: "#76e5d6", light: "#006a60" },
  { image: iris, dark: "#d0aeff", light: "#7041b2" },
  { image: ember, dark: "#ffae85", light: "#a13b18" },
  { image: frost, dark: "#94caff", light: "#1859ae" },
];

export function postScene(id: string) {
  const slug = id.split("/").pop() ?? id;
  const number = slug.match(/^\d+/);
  const index = number
    ? Number(number[0])
    : Array.from(slug).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const { image, dark, light } = scenes[index % scenes.length];
  return { image, style: `--night:${dark};--day:${light}` };
}
